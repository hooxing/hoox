import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AgentDefinitionDto,
  AgentMetricsRowDto,
  AgentRevisionDto,
  EvaluationMatrix,
} from "@hoox/protocol";
import { createPiModelCatalog } from "@hoox/protocol/pi-model-catalog";
import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { chooseLanguage } from "./header-controls.js";

const date = "2026-12-09T16:00:00.000Z";
const actor = {
  userId: "user_locale",
  displayName: "Morgan Lin",
  email: "operator@example.invalid",
};
const revisionId = "revision_locale";
const agent: AgentDefinitionDto = {
  id: "agent_locale",
  status: "published",
  generation: 13,
  currentRevisionId: revisionId,
  createdAt: date,
  updatedAt: date,
};
const name = "Global supply chain incident review and customer communications";
const longAgentName =
  "International partner shipment exception review, customer support queue routing, and cross-region escalation for critical supplier incidents";
const workspaceName = "International logistics · Supply chain risk and incident response";
const legacyWelcome = "Send a full incident report to the duty manager.";
const questions = [
  "Which distribution centers need a route change after the carrier delay?",
  "Compile a handover summary with customer impact and outstanding decisions.",
  "Compare the response times for European and Asia-Pacific logistics partners.",
];
const suiteName = "Annual enterprise support readiness and escalation coverage";
const caseName = "Escalate a critical outage";
const models = createPiModelCatalog().findModels({ providerId: "openrouter", limit: 300 });
const longModels = [...models].sort((a, b) => b.id.length - a.id.length).slice(0, 8);
const selectedModel = longModels[0];
const provider = {
  revision: 1,
  status: "active",
  probeStatus: "healthy",
  versionToken: 1,
  createdAt: date,
  updatedAt: date,
  createdBy: actor.userId,
  configuration: {
    providerKey: "openrouter",
    displayName: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai-completions",
    credentialConfigured: true,
    defaultModelId: selectedModel?.id,
    models: longModels.slice(0, 3).map((model) => ({
      id: model.id,
      name: model.name,
      enabled: true,
      reasoning: model.reasoning ?? false,
      contextWindow: model.contextWindow ?? 128000,
      maxTokens: model.maxTokens ?? 16000,
      input: ["text"],
    })),
  },
};
const statistics = {
  generatedAt: date,
  users: { total: 19474, registered24h: 279, disabled: 0, active7d: 12067 },
  conversations: { total: 803404, created24h: 4420, active24h: 25280, archived: 78 },
  runs: {
    total: 1955927,
    queued: 0,
    running: 28,
    succeeded24h: 23254,
    failed24h: 35,
    cancelled24h: 10,
  },
  dispatch: { pending: 0, claimed: 0 },
  sandboxes: { active: 200, paused: 12, cleanupPending: 0 },
  memory: { pending: 0, failed: 0 },
  automations: { active: 133, failedOccurrences24h: 0 },
  skills: { published: 43, installed: 103 },
  modelUsage24h: {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    models: [],
    inputTokens: 60365824,
    outputTokens: 45856038,
    outputTokensPerSecond: 145.4,
    cacheHitRate: 0.728,
  },
};

async function mockApi(
  page: Page,
  authenticated: boolean,
  theme: "dark" | "light",
  userAppEnabled = true,
  includePublishDraft = false,
  options?: {
    onboarding?: () => "empty" | "model-ready" | "draft" | "published";
    skillOnly?: boolean;
  },
) {
  await page.addInitScript(
    ({ authenticated, theme }) => {
      localStorage.setItem("hoox.admin-theme.v1", theme);
      if (authenticated) {
        localStorage.setItem(
          "hoox.admin-session.v1",
          JSON.stringify({
            accessToken: "hoox_session_fixture-token",
            expiresAt: "2099-12-31T23:59:59.000Z",
          }),
        );
      }
    },
    { authenticated, theme },
  );
  const revision: AgentRevisionDto = {
    id: revisionId,
    definitionId: agent.id,
    revision: 13,
    status: "published",
    createdAt: date,
    createdBy: actor.userId,
    createdByDisplayName: actor.displayName,
    digest: "a".repeat(64),
    versionNotes: "Updated the incident escalation and customer communications instructions.",
    content: {
      displayName: name,
      description: "Reviews incidents and prepares updates for global supply chain teams.",
      operatorInstructions: "Preserve time zones and cite the original reports.",
      welcomeMessage: legacyWelcome,
      suggestedQuestions: questions,
      model: { mode: "platform_default" },
      tools: { mode: "platform_default" },
      skillVersions: [],
      includeTenantSkills: true,
      sandboxIdleAction: "pause",
      memory: { mode: "platform_default" },
    },
  };
  const { content: revisionContent, ...revisionMetadata } = revision;
  const revisionSummary = {
    ...revisionMetadata,
    displayName: revisionContent.displayName,
    hasEvaluations: false,
  };
  const draft: AgentRevisionDto = {
    ...revision,
    id: "revision_locale_draft",
    revision: 14,
    status: "draft",
    versionNotes: "Added a suggested prompt for regional escalation and customer handovers.",
    content: {
      ...revision.content,
      suggestedQuestions: [
        ...questions,
        "Who needs a handover brief before reopening the affected distribution center?",
      ],
    },
  };
  const { content: draftContent, ...draftMetadata } = draft;
  const empty = { items: [] };
  const run = {
    tenantId: "tenant_locale",
    runId: "run_locale",
    threadId: "thread_locale",
    threadTitle: "Review the December supply-chain incident and summarize customer impact",
    userInput: "Summarize the business impact of the December incident and highlight the risks.",
    userEmail: actor.email,
    userDisplayName: actor.displayName,
    agentDisplayName: name,
    status: "failed",
    origin: "normal",
    createdAt: date,
    updatedAt: date,
    agentDefinitionId: agent.id,
    agentRevisionId: revision.id,
    agentRevisionNumber: revision.revision,
    attemptCount: 1,
    latestAttemptId: "attempt_locale",
    latestAttemptStatus: "failed",
    durationMs: 9285,
    toolCalls: 3,
    modelCalls: 2,
    failedToolCalls: 1,
    errorCount: 1,
    usage: {
      inputTokens: 20725,
      outputTokens: 3331,
      cacheReadTokens: 12614,
      generationDurationMs: 3890,
    },
  };
  const runDetail = {
    run: {
      ...run,
      attempts: [
        { attemptId: run.latestAttemptId, status: "failed", stage: "executing", createdAt: date },
      ],
    },
    attemptId: run.latestAttemptId,
    contentAccess: false,
    timeline: {
      records: [
        {
          id: "record_locale",
          sequence: 1,
          endSequence: 1,
          kind: "runtime",
          event: "runtime.notice",
          status: "failed",
          startedAt: date,
          summary: "模型服务不可用，内部诊断。",
          detail: { code: "DEPENDENCY_UNAVAILABLE", message: "模型服务不可用，内部诊断。" },
        },
      ],
      stats: {
        eventCount: 1,
        recordCount: 1,
        modelSteps: 2,
        toolCalls: 3,
        failedToolCalls: 1,
        errors: 1,
      },
    },
  };
  const suite = {
    suiteId: "suite_locale",
    name: includePublishDraft ? "Incident review checks" : suiteName,
    description: "Verify escalation paths for support tickets across regional on-call teams.",
    status: "active",
    contentVersion: 7,
    usedDefinitionIds: [agent.id],
    caseCount: 1,
    createdAt: date,
    updatedAt: date,
  };
  const data: Record<string, unknown> = {
    "/api/v1/installation": { initialized: true, setupTokenRequired: false },
    "/api/v1/auth/admin-principal": { ...actor, role: "admin" },
    "/api/v1/auth/me": { ...actor, id: actor.userId, canAccessAdmin: true },
    "/api/v1/public/branding": {
      productName: "Hoox",
      logoDataUrl: null,
      primaryColor: null,
      footerLinks: [],
      hiddenModules: [],
    },
    "/v1/admin/control/access": { allowed: true, actor },
    "/v1/admin/control/skill-publication-access": { role: "admin", namespaces: [] },
    "/v1/admin/control/skill-namespaces": [],
    "/v1/admin/control/identity": {
      versionToken: 3,
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      smtpPasswordConfigured: false,
      registrationEnabled: true,
      phoneEnabled: false,
      smsWebhookSecretConfigured: false,
      providers: ["google", "github", "wechat", "qq"].map((key) => ({
        key,
        enabled: false,
        clientId: "",
        secretConfigured: false,
      })),
    },
    "/v1/admin/control/branding": {
      generation: 1,
      configuration: {
        productName: "Hoox",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      },
    },
    "/v1/admin/control/web-tools": {
      enabled: true,
      searchProvider: "tavily",
      fetchProvider: null,
      defaultResultCount: 8,
      configuredProviders: { tavily: true, deepseek: false, baidu: false },
    },
    "/v1/admin/control/sandbox": {
      generation: 2,
      routing: {
        mode: "weighted",
        targets: [{ providerKey: "e2b", profileRevision: 1, weight: 1 }],
      },
      profiles: [
        {
          revision: 1,
          createdAt: date,
          probeStatus: "healthy",
          browserProbe: { ready: true, memoryMb: 4096 },
          configuration: {
            providerKey: "e2b",
            displayName: "International operations browser sandbox",
            endpoint: "e2b.app",
            credentialConfigured: true,
            policy: {
              templateId: "hoox-office-base",
              browserTemplateId: "hoox-office-browser",
              sessionTtlSeconds: 3600,
              operationTimeoutMs: 60_000,
              lifecycleTimeoutMs: 90_000,
              pausedRetentionSeconds: 86_400,
              idleAction: "pause",
            },
          },
        },
      ],
    },
    "/v1/admin/control/runs": { items: [run], contentAccess: false },
    "/v1/admin/control/runs/tenant_locale/run_locale": runDetail,
    "/v1/admin/control/runs/tenant_locale/run_locale/trajectory": {
      events: [],
      bytes: 0,
      hasMore: false,
    },
    "/v1/admin/control/evaluations/reviewer-models": { contentAccess: true, models: [] },
    "/v1/admin/control/evaluation-suites": { items: [suite], canCreate: true },
    "/v1/admin/control/evaluation-suites/suite_locale": {
      ...suite,
      contentAccess: true,
      reviewer: null,
      permissions: { canWrite: true, canExport: true, canLaunch: true },
    },
    "/v1/admin/control/evaluation-suites/suite_locale/cases": {
      contentAccess: true,
      contentVersion: 7,
      items: [
        {
          caseId: "case_locale",
          name: caseName,
          imported: false,
          content: {
            inputText: "Who should handle an outage affecting customers in two regions?",
            assertions: [],
            attachments: [],
          },
        },
      ],
    },
    "/v1/admin/control/evaluation-suites/suite_locale/batch-preview": {
      suiteContentVersion: 7,
      totalCases: 1,
      totalRuns: 1,
      missingTools: [],
    },
    "/v1/admin/control/evaluation-suites/suite_locale/batches": { items: [] },
    "/v1/admin/control/evaluation-suites/suite_locale/matrix": {
      baselineBatchId: null,
      columns: [],
      rows: [],
    },
    "/v1/admin/control/agent-access": {
      canRead: true,
      canWrite: true,
      canPublish: true,
      permissions: ["agents:manage"],
    },
    "/v1/admin/control/user-app": {
      enabled: userAppEnabled,
      agentDefinitionId: agent.id,
      generation: 1,
      agent: {
        id: agent.id,
        displayName: name,
        description: revision.content.description,
        welcomeMessage: legacyWelcome,
        suggestedQuestions: questions,
      },
    },
    "/v1/admin/control/user-app/features": {
      generation: 1,
      features: {
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      },
      team: {
        creationMode: "all",
        creatorUserIds: [],
        maxTeamsPerCreator: 3,
        maxMembersPerTeam: null,
      },
      mail: { configured: false, configurationPath: "/user-app?tab=auth" },
    },
    "/v1/admin/control/overview": {
      generation: 1,
      activeModel: provider,
      statistics,
      deploymentSettings: [],
      recentAudits: [],
    },
    "/v1/admin/control/model-providers": { items: [provider] },
    "/v1/admin/control/model-catalog/providers": {
      items: [
        {
          providerId: "openrouter",
          displayName: "OpenRouter",
          protocol: "openai-completions",
          protocols: ["openai-completions"],
          baseUrl: provider.configuration.baseUrl,
          modelCount: models.length,
        },
      ],
    },
    "/v1/admin/control/model-catalog/models": { items: longModels },
    "/v1/admin/control/model-providers/discover": { items: longModels },
    "/v1/admin/control/audits": empty,
    "/v1/admin/control/agent-metrics": { items: [], trend: [] },
    "/v1/admin/control/users": {
      total: 3,
      items: [
        {
          ...actor,
          status: "active",
          createdAt: date,
          lastActiveAt: date,
          activeSessions: 2,
          conversationCount: 1945,
          runCount: 9802,
        },
        {
          userId: "user_locale_mapping",
          displayName: "Customer incident escalations from the European shipping portal",
          email: "",
          source: "api_mapping",
          status: "active",
          createdAt: date,
          lastActiveAt: date,
          activeSessions: 0,
          conversationCount: 1278,
          runCount: 3402,
        },
        {
          userId: "user_locale_missing_name",
          displayName: "user_locale_missing_name",
          email: "",
          status: "disabled",
          createdAt: date,
          activeSessions: 0,
          conversationCount: 0,
          runCount: 0,
        },
      ],
    },
    "/v1/admin/control/agent-definitions": {
      canManage: true,
      defaultHarnessPrompt: "Use verifiable evidence and clearly identify assumptions.",
      items: [
        {
          definition: agent,
          revision: revisionSummary,
          description: revisionContent.description,
          pendingDraftRevisionId: includePublishDraft ? draft.id : null,
          pendingDraftRevision: includePublishDraft ? draft.revision : null,
        },
      ],
      builtinToolLimit: [],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
    } satisfies AdminAgentDefinitionList,
    [`/v1/admin/control/agent-definitions/${agent.id}/revisions`]: {
      definition: agent,
      items: includePublishDraft
        ? [
            {
              ...draftMetadata,
              displayName: draftContent.displayName,
              hasEvaluations: false,
              changedSections: ["display"],
            },
            revisionSummary,
          ]
        : [revisionSummary],
    },
    [`/v1/admin/control/agent-definitions/${agent.id}/revisions/${revision.id}`]: revision,
    [`/v1/admin/control/agent-definitions/${agent.id}/revisions/${draft.id}`]: draft,
    "/v1/admin/control/external-tools": { drafts: [], batches: [] },
    "/v1/admin/control/access-tokens": { items: [], nextCursor: null },
    "/v1/admin/control/integrations/tenants": {
      items: [
        {
          tenantId: "tenant_locale",
          displayName: workspaceName,
          kind: "personal",
          isDefault: true,
        },
        {
          tenantId: "tenant_locale_missing_name",
          displayName: "tenant_locale_missing_name",
          kind: "team",
          isDefault: false,
        },
      ],
    },
    "/v1/admin/control/integrations/tenant_locale/api-keys": {
      items: [
        {
          id: "key_locale",
          prefix: "hoox_sk_fixture",
          name: "Incident reporting service",
          scopes: ["threads:read", "runs:read"],
          createdAt: date,
        },
      ],
    },
    "/v1/admin/control/integrations/tenant_locale/webhooks": {
      items: [
        {
          id: "webhook_locale",
          name: "Incident status updates",
          endpointUrl: "https://events.example.invalid/incident-status",
          eventTypes: ["run.succeeded", "run.failed"],
          createdAt: date,
        },
      ],
    },
    "/v1/admin/skill-submissions": empty,
  };
  if (includePublishDraft) {
    const batch = evaluationRedesignFixtures.matrix.data.columns.find(
      (column) => column.target.revisionStatus === "draft",
    );
    if (!batch) throw new Error("The evaluation fixture is missing the draft batch.");
    const {
      comparedCases: _compared,
      passRateDelta: _delta,
      passedToUnknownCases: _inconclusive,
      suiteVersionDiffers: _version,
      reviewerConfigDiffers: _config,
      ...batchSummary
    } = batch;
    data["/v1/admin/control/evaluation-suites/suite_locale/batches"] = {
      items: [
        {
          ...batchSummary,
          suiteId: suite.suiteId,
          target: { definitionId: agent.id, revisionId: draft.id, revisionStatus: draft.status },
          totalCases: 3,
          passedCases: 3,
        },
      ],
    };
  }
  await page.route(/(?:\/api)?\/v1\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const request = route.request();
    const send = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "request_fixture", data: value } });
    if (options?.skillOnly) {
      if (path === "/v1/admin/control/access") return send({ allowed: false });
      if (path === "/v1/admin/control/skill-publication-access")
        return send({ role: "publisher", namespaces: ["fixture-team"] });
    }
    const stage = options?.onboarding?.();
    if (stage && path === "/v1/admin/control/overview") {
      return send({
        generation: 1,
        ...(stage === "empty" ? {} : { activeModel: provider }),
        statistics,
        deploymentSettings: [],
      });
    }
    if (stage === "draft" && path === "/v1/admin/control/user-app") {
      return send({ enabled: true, generation: 1, agentDefinitionId: "agent_default" });
    }
    if (stage && path === "/v1/admin/control/agent-definitions") {
      return send({
        ...(data[path] as AdminAgentDefinitionList),
        items:
          stage === "draft"
            ? [name, longAgentName].map((displayName, index) => {
                const id = index === 0 ? agent.id : "agent_partner_shipments";
                return {
                  definition: { ...agent, id, status: "draft", currentRevisionId: undefined },
                  revision: {
                    ...revisionSummary,
                    id: index === 0 ? revisionId : "revision_partner_shipments",
                    definitionId: id,
                    displayName,
                    status: "draft",
                  },
                };
              })
            : stage === "published"
              ? [{ definition: agent, revision: revisionSummary }]
              : [],
      });
    }
    if (stage && path === "/v1/admin/control/audits") {
      return send({
        items: [
          {
            auditId: "audit_locale",
            actorUserId: actor.userId,
            objectKind: "model_provider",
            objectKey: "openrouter",
            revision: 1,
            action: "publish",
            outcome: "succeeded",
            reason: "Activated the model for global incident response.",
            createdAt: date,
          },
        ],
      });
    }
    if (stage && path === "/v1/admin/control/agent-metrics") {
      const item: AgentMetricsRowDto = {
        windowStart: date,
        agentDefinitionId: agent.id,
        agentRevisionId: revisionId,
        tenantId: run.tenantId,
        agentName: name,
        revisionNumber: revision.revision,
        tenantName: workspaceName,
        origin: "api",
        currency: null,
        runCount: 2170,
        succeededCount: 2150,
        failedCount: 20,
        resultUnknownCount: 0,
        resolvedCount: 2170,
        successRate: 2150 / 2170,
        failureRate: 20 / 2170,
        resultUnknownRate: 0,
        latencyP50Ms: 3800,
        latencyP90Ms: 8500,
        latencyP99Ms: 16100,
        averageModelRounds: 3.5,
        feedbackUpCount: 0,
        feedbackUpRate: null,
        feedbackDownCount: 0,
        feedbackDownRate: null,
        toolCalls: 6531,
        failedToolCalls: 49,
        toolFailureRate: 49 / 6531,
        inputTokens: 20340856,
        outputTokens: 9025291,
        cacheReadTokens: 7129923,
        cost: null,
      };
      return send({ items: [item] });
    }
    if (stage === "draft" && path === "/v1/admin/control/runs") {
      const filters = request.postDataJSON();
      return send({
        items:
          filters.origin === "playground"
            ? [{ ...run, status: "succeeded", origin: "playground" }]
            : [],
        contentAccess: false,
      });
    }
    if (path === "/api/v1/installation/login") {
      return route.fulfill({
        status: 401,
        json: {
          error: { code: "UNKNOWN_FIXTURE_CODE", message: "内部诊断，不应出现在英文界面。" },
        },
      });
    }
    if (Object.hasOwn(data, path)) {
      return route.fulfill({
        json: { version: "v1", requestId: "request_fixture", data: data[path] },
      });
    }
    if (/\/(?:runs|evaluation-suites|api-keys|webhooks|skill-submissions)(?:\/|$)/u.test(path)) {
      return route.fulfill({ json: { data: empty } });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  return { data, revision, revisionSummary, draft };
}

async function capture(
  page: Page,
  info: TestInfo,
  name: string,
  fullPage = true,
  language: "en" | "zh-CN" = "en",
) {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    overflow: [...document.querySelectorAll<HTMLElement>("main *")]
      .filter(
        (element) =>
          element.getBoundingClientRect().right > window.innerWidth + 1 &&
          element.getBoundingClientRect().width > 0 &&
          !element.closest("[aria-hidden=true]"),
      )
      .slice(0, 10)
      .map((element) => element.getAttribute("class") ?? element.tagName),
  }));
  expect(widths.document, `${name}: ${widths.overflow.join(", ")}`).toBeLessThanOrEqual(
    widths.viewport,
  );
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  const fileName = `admin-${language}-${name}`;
  const visibleCopy = await page.locator("body").innerText();
  if (language === "en")
    expect(visibleCopy.replaceAll("中文", ""), name).not.toMatch(/\p{Unified_Ideograph}/u);
  if (exportDir) {
    await mkdir(exportDir, { recursive: true });
    await writeFile(join(exportDir, `${fileName}.txt`), visibleCopy);
  }
  await page.screenshot({
    path: exportDir ? join(exportDir, `${fileName}.png`) : info.outputPath(`${fileName}.png`),
    animations: "disabled",
    fullPage,
  });
}

const mainPages = [
  ["operations", "Operations"],
  ["agent-definitions", "Agents"],
  ["agent-definitions/draft/new", "Agents"],
  ["agent-definitions/agent_locale", "Agents"],
  ["agent-definitions/agent_locale?tab=config", "Agents"],
  ["agent-definitions/agent_locale?tab=tools", "Agents"],
  ["agent-definitions/agent_locale?tab=versions", "Agents"],
  ["agent-definitions/agent_locale?tab=evaluations", "Agents"],
  ["evaluations", "Evaluation suites"],
  ["evaluations/launch", "Evaluation suites"],
  ["evaluations/suite_locale", "Evaluation suites"],
  ["evaluations/suite_locale/cases", "Evaluation suites"],
  ["evaluations/suite_locale/launch", "Evaluation suites"],
  ["playground", "Playground"],
  ["agent-definitions/agent_locale?tab=runs", "Agents"],
  ["agent-definitions/agent_locale?tab=runs&trace=run_locale&traceSpace=tenant_locale", "Agents"],
  ["user-app", "User app"],
  ["user-app?tab=auth", "User app"],
  ["user-app?tab=features", "User app"],
  ["user-app?tab=branding", "User app"],
  ["models", "Models"],
  ["memory", "Memory"],
  ["sandboxes", "Sandboxes"],
  ["web-tools", "Web tools"],
  ["external-tools", "MCP"],
  ["external-tools/http-preview", "MCP"],
  ["skills", "Skills"],
  ["settings", "Run settings"],
  ["operations/users", "Operations"],
  ["operations/audit", "Operations"],
  ["access-tokens", "Admin credentials"],
  ["integrations", "API access"],
  ["integrations/webhooks", "API access"],
] as const;

test("main pages fit 1280px and 1470px with long tool names", async ({ page }) => {
  const { data } = await mockApi(page, true, "light");
  const toolName = "mcp__enterprise_resource_planning__create_purchase_order_approval_request";
  data["/v1/admin/control/evaluation-suites/suite_locale/cases"] = {
    contentAccess: true,
    contentVersion: 7,
    items: [
      {
        caseId: "case_locale",
        name: longAgentName,
        imported: false,
        content: {
          inputText: toolName,
          assertions: [
            { kind: "tool_called", negate: true, toolName },
            { kind: "tool_called_args", toolName, expectedArgs: { order_id: 1 } },
          ],
          toolResponses: [{ toolName, status: 503, body: toolName.repeat(3) }],
          attachments: [],
        },
      },
    ],
  };
  data["/v1/admin/control/access-tokens"] = {
    nextCursor: null,
    items: [
      {
        id: "token_locale",
        name: toolName,
        scopes: ["agent-config:write"],
        createdBy: actor.userId,
        createdAt: date,
        lastUsedAt: date,
        expiresAt: "2099-12-31T23:59:59.000Z",
        revokedAt: null,
      },
    ],
  };
  const pages = [
    ["evaluations/suite_locale/cases", ".eval-redesign-table tbody tr"],
    ["agent-definitions", ".agent-card"],
    ["evaluations", ".eval-redesign-table tbody tr"],
    ["agent-definitions/agent_locale?tab=runs", ".runs-table tbody tr"],
    ["access-tokens", ".ant-table-row"],
  ] as const;
  for (const width of [1280, 1470]) {
    await page.setViewportSize({ width, height: 850 });
    for (const [path, row] of pages) {
      await page.goto(`/admin/${path}`);
      await expect(page.locator(row).first()).toBeVisible();
      if (path.endsWith("/cases")) {
        await page.locator(row).first().getByRole("button", { name: "编辑" }).click();
        await expect(page.locator(".eval-case-drawer .eval-check-row").nth(2)).toBeVisible();
      }
      // 页面本身和表格等内部滚动区都不应需要横向滚动。
      const overflowing = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll<HTMLElement>("body *")]
          .filter(
            (element) =>
              element.scrollWidth > element.clientWidth + 1 &&
              (element === document.documentElement ||
                /auto|scroll/.test(getComputedStyle(element).overflowX)),
          )
          .map((element) => element.className || element.tagName),
      );
      expect(overflowing, `${path} at ${width}px`).toEqual([]);
    }
  }
  // 矮窗口里不滚动也能点到保存；保存失败的提示要能看见。
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto("/admin/evaluations/suite_locale/cases");
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const drawer = page.locator(".eval-case-drawer");
  await expect(drawer.getByRole("button", { name: /保\s?存/u })).toBeInViewport({ ratio: 1 });
  await drawer.getByRole("textbox", { name: "题目名称" }).fill("");
  await drawer.getByRole("button", { name: /保\s?存/u }).click();
  await expect(drawer.getByRole("alert")).toBeInViewport();
});

for (const locale of ["zh-CN", "en"] as const) {
  test(`${locale}: publication dialog accepts a reason for the revision history`, async ({
    page,
  }, info) => {
    const { data, revisionSummary, draft } = await mockApi(page, true, "light", true, true);
    await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
    const zh = locale === "zh-CN";
    const reason = zh
      ? "保留草稿，待完成欧洲与亚太物流合作方的跨时区交接回归后复审。"
      : "Retain the draft pending regression coverage for handovers between European and Asia-Pacific logistics partners.";
    const historyPath = `/v1/admin/control/agent-definitions/${agent.id}/revisions`;
    const history = data[historyPath] as AdminAgentRevisionHistory;
    data[historyPath] = {
      ...history,
      items: history.items.map((item) =>
        item.id === draft.id
          ? { ...item, publicationDecision: { outcome: "not_published", reason, recordedAt: date } }
          : { ...revisionSummary, isCurrent: true },
      ),
    };
    await page.goto(`/admin/agent-definitions/${agent.id}?tab=versions`);
    const historyPanel = page.locator(".agent-rev-timeline");
    await expect(
      historyPanel.getByText(zh ? "线上" : "Live", { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
    await expect(historyPanel).not.toContainText(/agent_locale|revision_locale/);
    await historyPanel.scrollIntoViewIfNeeded();
    await capture(page, info, "agent-publication-history", false, locale);
    await page
      .getByRole("button", { name: zh ? "发布此版本" : "Publish this version", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    const textbox = dialog.getByRole("textbox", {
      name: zh ? "原因（选填）" : "Reason (optional)",
    });
    await textbox.fill(
      zh
        ? "跨时区供应链故障的升级通知和对外状态更新已通过完整回归。"
        : "Regression checks passed for incident escalation and customer updates across all supported time zones.",
    );
    await expect(dialog).not.toContainText(/agent_locale|revision_locale_draft/);
    await capture(page, info, "agent-publication-reason", false, locale);
  });

  test(`${locale}: evaluation preflight counts repeated runs before launch`, async ({
    page,
  }, info) => {
    const { data } = await mockApi(page, true, "light");
    const suitePath = "/v1/admin/control/evaluation-suites/suite_locale";
    data[suitePath] = { ...(data[suitePath] as object), caseCount: 14 };
    data["/v1/admin/control/evaluation-suites"] = {
      items: [data[suitePath]],
      canCreate: true,
    };
    await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
    await page.route("**/evaluation-suites/suite_locale/batch-preview", async (route) => {
      const body = route.request().postDataJSON() as { repeats?: number };
      await route.fulfill({
        json: {
          data: {
            suiteId: "suite_locale",
            suiteVersion: 7,
            totalCases: 14,
            totalRuns: 14 * (body.repeats ?? 1),
            missingTools: [],
            estimate: null,
          },
        },
      });
    });
    await page.goto(
      `/admin/evaluations/suite_locale/launch?definitionId=${agent.id}&revisionId=${revisionId}`,
    );
    const zh = locale === "zh-CN";
    await page.getByText(zh ? "高级设置" : "Advanced settings").click();
    const repeats = page.getByRole("spinbutton", {
      name: zh ? "每题运行次数" : "Runs per test case",
    });
    await repeats.fill("3");
    await repeats.press("Tab");
    const summary = page.getByRole("complementary", {
      name: zh ? "运行预检与预估" : "Preflight and estimate",
    });
    await expect(summary.locator(".ev-big strong")).toHaveText("42");
    await expect(page.locator(".platform-content")).not.toContainText(
      /agent_locale|suite_locale|revision_locale/,
    );
    await capture(page, info, "evaluation-repeat-preview", false, locale);
  });

  test(`${locale}: script grader verdicts show status, score and reason`, async ({
    page,
  }, info) => {
    const { data } = await mockApi(page, true, "light");
    const zh = locale === "zh-CN";
    await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
    const suitePath = "/v1/admin/control/evaluation-suites/suite_locale";
    data[suitePath] = {
      ...(data[suitePath] as object),
      name: zh ? "贷款回归" : "Loan regression",
      description: zh ? "核对测试贷款的金额和期数。" : "Verify the amount and term of test loans.",
      caseCount: 3,
    };
    const batch = {
      ...evaluationRedesignFixtures.batch.data,
      batchId: "batch_script_grader",
      suiteId: "suite_locale",
      target: { definitionId: agent.id, revisionId, revisionStatus: "published" },
      totalCases: 3,
      passedCases: 1,
      failedCases: 1,
      unknownCases: 1,
      passRate: 0.5,
    };
    const cases = [
      {
        key: "passed",
        name: zh ? "金额和期数正确" : "Correct amount and term",
        label: zh ? "通过" : "Passed",
        score: 1,
        reason: zh
          ? "已核对测试贷款记录，金额与期数正确。"
          : "The test loan record matches the amount and term.",
      },
      {
        key: "failed",
        name: zh ? "期数写错" : "Wrong term",
        label: zh ? "未通过" : "Failed",
        score: 0,
        reason: zh
          ? "贷款记录是 12 期，题目要求 24 期。"
          : "The loan term is 12 months. The case requires 24.",
      },
      {
        key: "unknown",
        name: zh ? "测试库暂不可用" : "Test database unavailable",
        label: zh ? "无法判定" : "Inconclusive",
        score: undefined,
        reason: undefined,
      },
    ] as const;
    data[`${suitePath}/batches/${batch.batchId}`] = batch;
    data[`${suitePath}/matrix`] = {
      baselineBatchId: batch.batchId,
      columns: [
        {
          ...batch,
          comparedCases: null,
          passRateDelta: null,
          passedToUnknownCases: 0,
          suiteVersionDiffers: false,
          reviewerConfigDiffers: false,
        },
      ],
      rows: cases.map(({ key, name, score }) => ({
        caseId: `case_${key}`,
        name,
        imported: false,
        cells: [
          {
            batchId: batch.batchId,
            outcome: key,
            score,
            ...(key === "unknown" ? { waitingForScript: true } : {}),
            change: "unchanged",
            canOpenDetail: true,
          },
        ],
      })),
    };
    for (const { key, name, reason, score } of cases) {
      const fixture = evaluationRedesignFixtures.detailVisible.data;
      const detailPath = `${suitePath}/batches/${batch.batchId}/cases/case_${key}`;
      data[`${detailPath}/trajectory`] = {
        contentAccess: true,
        evidenceStatus: "not_recorded",
        events: [],
      };
      data[detailPath] = {
        ...fixture,
        suiteId: batch.suiteId,
        batchId: batch.batchId,
        caseId: `case_${key}`,
        imported: false,
        name,
        outcome: key,
        score,
        run: {
          tenantId: "tenant_locale",
          runId: `run_${key}`,
          modelGenerationMs: 1130,
          attempts: [{ attemptId: `attempt_${key}`, evidenceStatus: "not_recorded" }],
        },
        assertions: [
          {
            assertionIndex: 0,
            outcome: key,
            score,
            ...(reason ? {} : { reasonCode: "local_grader_pending" }),
          },
        ],
        content: {
          assertions: [{ kind: "local_grader" }],
          inputText: zh
            ? "请为客户 C-2048 申请 80000 元贷款，分 24 期。"
            : "Apply for a loan of 80,000 over 24 months for customer C-2048.",
          finalReply: zh ? "贷款申请已提交。" : "The loan application was submitted.",
          attachments: [],
          explanations: reason ? [{ assertionIndex: 0, reason }] : [],
        },
      };
    }
    await page.goto(
      `/admin/agent-definitions/${agent.id}?tab=verify&suite=suite_locale&run=${batch.batchId}`,
    );
    const waitingRow = page.getByRole("row", { name: new RegExp(cases[2].name, "u") });
    await expect(waitingRow).toContainText(zh ? "等待脚本评分" : "Waiting for script");
    await expect(waitingRow).not.toContainText(zh ? "无法判定" : "Inconclusive");
    await capture(page, info, "script-grader-run", false, locale);
    for (const { key, name, label, reason, score } of cases) {
      await page
        .getByRole("row", { name: new RegExp(name, "u") })
        .getByRole("button", { name })
        .click();
      const dialog = page.getByRole("dialog");
      const header = dialog.locator(".ant-drawer-header");
      await expect(header).toContainText(name);
      await expect(header).not.toContainText(/batch_script_grader|case_|run_/u);
      const verdicts = dialog.locator(".eval-verdicts");
      await expect(verdicts).toContainText(label);
      if (score !== undefined) await expect(verdicts).toContainText(score.toFixed(2));
      const assertion = dialog.locator(".eval-result-checks tbody tr");
      await expect(assertion).toContainText(zh ? "脚本评分" : "Script grader");
      await expect(assertion).toContainText(reason ?? (zh ? "等待脚本评分" : "Waiting for script"));
      if (!reason) {
        await expect(assertion).toContainText(
          `hoox eval run ${batch.suiteId} --batch ${batch.batchId} -- node ./evals/grader.mjs`,
        );
        await expect(
          assertion.getByRole("button", { name: zh ? "复制命令" : "Copy command" }),
        ).toBeVisible();
      }
      await capture(page, info, `script-grader-${key}`, false, locale);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
    const caseFixture = evaluationRedesignFixtures.casesVisible.data.items[0];
    if (!caseFixture || !("content" in caseFixture)) throw new Error("missing case fixture");
    data[`${suitePath}/cases`] = {
      contentAccess: true,
      contentVersion: 7,
      items: cases.map(({ key, name }) => ({
        ...caseFixture,
        caseId: `case_${key}`,
        imported: false,
        name,
        content: {
          ...caseFixture.content,
          source: undefined,
          inputText: zh
            ? "请为客户 C-2048 申请 80000 元贷款，分 24 期。"
            : "Apply for a loan of 80,000 over 24 months for customer C-2048.",
          attachments: [],
          assertions: [{ kind: "local_grader" }],
        },
      })),
    };
    await page.goto("/admin/evaluations/suite_locale/cases");
    const firstRow = page.getByRole("row", { name: new RegExp(cases[0].name, "u") });
    await firstRow.getByRole("button", { name: zh ? "编辑" : "Edit", exact: true }).click();
    const editorRow = page.locator(".eval-case-drawer .eval-check-row").nth(1);
    await expect(editorRow).toContainText(zh ? "脚本评分" : "Script grader");
    await expect(editorRow).toContainText(
      zh
        ? "评测后用 hoox eval run 回传脚本结果。"
        : "Run hoox eval run after evaluation to submit script results.",
    );
    await expect(editorRow.locator(".eval-check-content").getByRole("textbox")).toHaveCount(0);
    await expect(editorRow.locator(".eval-check-content").getByRole("spinbutton")).toHaveCount(0);
    await capture(page, info, "script-grader-cases", false, locale);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`${locale}: evaluation configured tool responses in ${theme}`, async ({ page }, info) => {
      const { data } = await mockApi(page, true, theme);
      const zh = locale === "zh-CN";
      await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
      const suitePath = "/v1/admin/control/evaluation-suites/suite_locale";
      const fixtures = evaluationRedesignFixtures;
      const [item] = fixtures.casesVisible.data.items;
      const {
        rows: [row],
        columns: [, column],
      } = fixtures.matrix.data;
      assert.ok(item && row && column);
      const name = zh ? item.name : "Test a refund request";
      const toolName = "http__refund";
      const body = JSON.stringify({ error: zh ? "系统繁忙" : "Service unavailable" });
      const content = {
        inputText: zh ? item.content.inputText : "Refund 50 for test order 123.",
        assertions: [{ kind: "tool_called", toolName }],
        attachments: [],
        toolResponses: [{ toolName, status: 500, body }],
      };
      data[`${suitePath}/cases`] = {
        ...fixtures.casesVisible.data,
        items: [{ ...item, name, content }],
      };
      data[`${suitePath}/batches/${column.batchId}`] = {
        ...fixtures.batch.data,
        batchId: column.batchId,
        suiteId: "suite_locale",
      };
      data[`${suitePath}/matrix`] = {
        baselineBatchId: column.batchId,
        columns: [column],
        rows: [
          { ...row, name, cells: row.cells.filter(({ batchId }) => batchId === column.batchId) },
        ],
      };
      const detail = fixtures.detailVisible.data;
      const detailPath = `${suitePath}/batches/${column.batchId}/cases/${item.caseId}`;
      data[detailPath] = {
        ...detail,
        suiteId: "suite_locale",
        name,
        content: {
          ...content,
          explanations: [],
          finalReply: zh
            ? "退款服务暂时不可用，退款未提交。"
            : "The refund service is unavailable; no refund was submitted.",
        },
      };
      data[`${detailPath}/trajectory`] = {
        contentAccess: true,
        evidenceStatus: detail.evidenceStatus,
        events: [
          {
            sequence: 1,
            occurredAt: date,
            lane: "tool",
            kind: "tool.completed",
            content: { toolName, fields: { configured: true } },
          },
        ],
      };

      const label = zh ? "指定工具返回" : "Configured tool responses";
      await page.goto("/admin/evaluations/suite_locale/cases");
      await page.getByRole("button", { name: zh ? "编辑" : "Edit", exact: true }).click();
      const drawer = page.locator(".eval-case-drawer");
      await drawer.getByRole("button", { name: new RegExp(`${label} 1`, "u") }).click();
      const responses = drawer.getByRole("region", { name: label });
      await expect(responses.getByRole("textbox").first()).toHaveValue(toolName);
      await expect(responses.getByRole("spinbutton")).toHaveValue("500");
      await expect(responses.getByRole("textbox").nth(1)).toHaveValue(body);
      await capture(page, info, `configured-tool-cases-${theme}`, false, locale);

      await page.goto(
        `/admin/agent-definitions/${agent.id}?tab=verify&suite=suite_locale&run=${column.batchId}`,
      );
      await page
        .getByRole("row", { name: new RegExp(name, "u") })
        .getByRole("button", { name })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText(zh ? "输入与回复" : "Input and reply").click();
      await expect(dialog.getByRole("region", { name: label })).toContainText(body);
      await dialog
        .getByRole("region", { name: zh ? "执行轨迹" : "Execution trace" })
        .locator("summary")
        .first()
        .click();
      const marker = dialog
        .locator(".eval-traj-ledger")
        .getByRole("button", { name: /tool\.completed/u });
      await expect(marker).toContainText(zh ? "使用了指定返回" : "Used configured response");
      await marker.scrollIntoViewIfNeeded();
      await capture(page, info, `configured-tool-result-${theme}`, false, locale);
    });
  }

  for (const theme of ["light", "dark"] as const)
    test(`${locale}: repeated runs and comparison keep every outcome in ${theme}`, async ({
      page,
    }, info) => {
      const { data, revisionSummary } = await mockApi(page, true, theme);
      const zh = locale === "zh-CN";
      await page.setViewportSize({ width: 1440, height: 1120 });
      await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
      const suitePath = "/v1/admin/control/evaluation-suites/suite_locale";
      const sampleGroupId = "eval_samples_74dbc223-96fe-4800-afc9-1d21ed3b0e44";
      const caseNames = zh
        ? [
            "核实两个地区同时停运时的跨时区升级与交接流程",
            "向受承运商延误影响的客户发送状态更新",
            "核对受影响客户、备用交付路线和新的预计到货时间",
            "按不同地区的值班时间安排升级并确认交接人",
            "为合作伙伴汇总尚未确认的交付时间和后续动作",
          ]
        : [
            "Coordinate escalation and handover when an outage affects two regions",
            "Prepare a customer status update after a regional carrier delay",
            "Verify affected customers, alternative delivery routes, and revised arrival times",
            "Escalate to the on-call operator in each region and confirm who owns the handover",
            "Summarize unresolved delivery estimates and next steps for logistics partners",
          ];
      const outcomes = [
        ["passed", "failed", "unknown"],
        ["passed", "failed", "passed"],
        ["failed", "passed", "passed"],
        ["passed", "passed", "cancelled"],
        ["passed", "unknown", "running"],
      ] as const;
      const batches = [
        {
          passedCases: 4,
          failedCases: 1,
          unknownCases: 0,
          cancelledCases: 0,
          passRate: 0.8,
          averageScore: 0.86,
        },
        {
          passedCases: 2,
          failedCases: 2,
          unknownCases: 1,
          cancelledCases: 0,
          passRate: 0.5,
          averageScore: 0.69,
        },
        { passedCases: 2, failedCases: 0, unknownCases: 1, cancelledCases: 1, passRate: 1 },
      ].map((counts, index) => ({
        ...evaluationRedesignFixtures.batch.data,
        ...counts,
        batchId: `eval_batch_c31e61e6-ccdc-4bff-9a89-887763d2200${index}`,
        sampleGroupId,
        suiteId: "suite_locale",
        target: { definitionId: agent.id, revisionId, revisionStatus: "published" as const },
        totalCases: caseNames.length,
        status: index === 2 ? ("running" as const) : ("completed" as const),
      }));
      data[suitePath] = {
        ...(data[suitePath] as object),
        caseCount: caseNames.length,
        ...(zh
          ? {
              name: "物流服务升级流程与客户通知评测",
              description: "检查客服工单从地区值班团队到合作伙伴的升级路径。",
            }
          : {}),
      };
      if (zh) {
        const summary = {
          ...revisionSummary,
          displayName: "跨区域物流异常复核与客户沟通助手",
          versionNotes: "更新跨时区升级和客户通知规则。",
        };
        const agentPath = "/v1/admin/control/agent-definitions";
        data[agentPath] = {
          ...(data[agentPath] as object),
          items: [{ definition: agent, revision: summary }],
        };
        data[`${agentPath}/${agent.id}/revisions`] = { definition: agent, items: [summary] };
      }
      const samples = batches.map(({ batchId, passedCases, totalCases, status }) => ({
        batchId,
        passedCases,
        totalCases,
        status,
      }));
      data["/v1/admin/control/evaluations/batches"] = {
        items: batches.map((batch) => ({ ...batch, suiteName: "suite", revision: 3, samples })),
      };
      data[`${suitePath}/agents`] = { items: [] };
      for (const batch of batches) data[`${suitePath}/batches/${batch.batchId}`] = batch;
      const matrix: EvaluationMatrix = {
        baselineBatchId: batches[0]?.batchId ?? null,
        columns: batches.map((batch, index) => ({
          ...batch,
          comparedCases: [null, 4, 2][index] ?? null,
          passRateDelta: [null, -0.25, 0.5][index] ?? null,
          passedToUnknownCases: index === 0 ? 0 : 1,
          suiteVersionDiffers: false,
          reviewerConfigDiffers: false,
        })),
        rows: outcomes.map((results, index) => {
          const name = caseNames[index];
          assert.ok(name);
          const passed = results.filter((outcome) => outcome === "passed").length;
          const failed = results.filter((outcome) => outcome === "failed").length;
          return {
            caseId: `eval_case_989e7c6a-ed2e-4d95-acf4-3c6b206bb20${index}`,
            name,
            imported: false,
            cells: results.map((outcome, sample) => {
              const batch = batches[sample];
              assert.ok(batch);
              const baseline = results[0];
              const lostJudgment = baseline === "passed" && outcome === "unknown";
              return {
                batchId: batch.batchId,
                outcome,
                change:
                  outcome === baseline
                    ? "unchanged"
                    : outcome === "failed"
                      ? "regressed"
                      : outcome === "passed"
                        ? "improved"
                        : "changed",
                ...(outcome === baseline
                  ? {}
                  : { changeReason: lostJudgment ? "passed_to_unknown" : "status_change" }),
                ...(outcome === "passed" || outcome === "failed"
                  ? { score: outcome === "failed" ? 0.41 : sample === 0 ? 0.98 : 0.76 }
                  : {}),
                canOpenDetail: true,
              };
            }),
            sampleRates: [
              {
                sampleGroupId,
                selected: results.length,
                passed,
                failed,
                unknown: results.filter((outcome) => outcome === "unknown").length,
                cancelled: results.filter((outcome) => outcome === "cancelled").length,
                pending: results.filter((outcome) => outcome === "running").length,
                passRate: passed / (passed + failed),
              },
            ],
          };
        }),
      };
      data[`${suitePath}/matrix`] = matrix;
      const [first, second] = batches.map((batch) => batch.batchId);
      await page.goto(
        `/admin/agent-definitions/${agent.id}?tab=verify&suite=suite_locale&run=${first}`,
      );
      await expect(page.locator(".ev-samples button")).toHaveCount(3);
      const row = page.getByRole("row").filter({ hasText: caseNames[0] });
      await expect(
        row.getByRole("img", { name: zh ? "3 次里通过 1 次" : "Passed 1 of 3 runs" }),
      ).toBeVisible();
      await capture(page, info, `evaluation-repeated-run-${theme}`, true, locale);

      await page.goto(
        `/admin/agent-definitions/${agent.id}?tab=verify&suite=suite_locale&compare=${first},${second}`,
      );
      await expect(page.locator(".ev-compare-card")).toHaveCount(2);
      const lost = page
        .getByRole("row")
        .filter({ hasText: caseNames[4] })
        .getByRole("rowheader")
        .filter({ hasText: zh ? "通过 → 无法判定" : "Passed → inconclusive" });
      await expect(lost).toBeVisible();
      await expect(lost).not.toContainText(zh ? "转为未通过" : "Now failing");
      await expect(page.locator(".platform-content")).not.toContainText(
        /eval_(?:batch|case|samples)_|agent_locale|revision_locale/,
      );
      await capture(page, info, `evaluation-compare-${theme}`, true, locale);
    });

  for (const theme of ["light", "dark"] as const)
    test(`${locale}: evaluation cases stay readable with long names in ${theme}`, async ({
      page,
    }, info) => {
      const { data } = await mockApi(page, true, theme);
      const zh = locale === "zh-CN";
      await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
      const [fixture] = evaluationRedesignFixtures.casesVisible.data.items;
      if (!fixture || !("content" in fixture)) throw new Error("缺少题目夹具");
      const names = zh
        ? [
            "真实对话 · 华东区门店运营与调度复盘助理 · 12/11 03:30",
            "真实对话 · 门店助手 · 12/11 09:05",
          ]
        : [
            "Real conversation · Regional store operations and dispatch review assistant · Dec 11 03:30",
            "Real conversation · Store assistant · Dec 11 09:05",
          ];
      const inputs = zh
        ? [
            "请把上周各门店的客诉按原因归类，写明每类的数量、负责人和下一步，".repeat(6),
            "第二家呢？",
          ]
        : [
            "Group last week's store complaints by cause, with counts, owners and next steps. ".repeat(
              6,
            ),
            "What about the second one?",
          ];
      const priorTurns = ["run_before_1", "run_before_2", "run_before_3"].map((runId) => ({
        runId,
        createdAt: "2026-12-10T19:00:00.000Z",
        userText: "…",
        attachmentNames: [],
      }));
      data["/v1/admin/control/evaluation-suites/suite_locale/cases"] = {
        contentAccess: true,
        contentVersion: 7,
        items: names.map((name, index) => ({
          ...fixture,
          caseId: `eval_case_989e7c6a-ed2e-4d95-acf4-3c6b206bb20${index}`,
          name,
          content: {
            ...fixture.content,
            inputText: inputs[index],
            attachments: [],
            ...(index === 1 ? { priorTurns } : {}),
          },
        })),
      };
      await page.goto("/admin/evaluations/suite_locale/cases");
      const fields = page.locator(".eval-cases-table .eval-redesign-link-btn");
      await expect(fields).toHaveCount(2);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        // 侧栏收起有动画，等布局稳定再检查溢出。
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
        await capture(page, info, `evaluation-cases-${theme}-${width}`, false, locale);
      }
      for (const field of await fields.all())
        expect(
          await field.evaluate(
            (element) =>
              element.scrollWidth <= element.clientWidth + 1 &&
              element.scrollHeight <= element.clientHeight + 1,
          ),
        ).toBe(true);
      await expect(page.locator(".platform-content")).not.toContainText(/eval_case_|run_/);
      await expect(page.getByText(zh ? "含前文 3 轮" : "Earlier turns included: 3")).toBeVisible();
      await page
        .getByRole("button", { name: zh ? "来自真实对话" : "From a real conversation" })
        .first()
        .click();
      await expect(page).toHaveURL(/\/runs\/tenant_fixture\/run_source$/);
    });

  test(`${locale}: evaluation preflight explains a missing reviewer`, async ({ page }, info) => {
    await mockApi(page, true, "light");
    await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
    await page.route("**/evaluation-suites/suite_locale/batch-preview", async (route) => {
      const message = "套件含模型评分断言，请先配置评审模型和评分标准";
      await route.fulfill({
        status: 400,
        json: {
          version: "v1",
          requestId: "request_fixture",
          error: { code: "INVALID_REQUEST", message: "评测请求无效", retryable: false },
          validationErrors: [{ path: "/reviewer", code: "REVIEWER_REQUIRED", message }],
        },
      });
    });
    await page.goto(
      `/admin/evaluations/suite_locale/launch?definitionId=${agent.id}&revisionId=${revisionId}`,
    );
    const expected =
      locale === "en"
        ? "This suite has judge checks or multi-turn cases. Choose a judge model in suite settings first."
        : "评测集里有裁判检查项或多轮题，请先在评测集设置里选裁判模型。";
    await expect(page.getByRole("alert").filter({ hasText: expected })).toBeVisible();
    await expect(page.locator(".platform-content")).not.toContainText(
      /agent_locale|suite_locale|revision_locale/,
    );
    await capture(page, info, "evaluation-missing-reviewer", false, locale);
  });
}

test.describe("Admin trim batch 4", () => {
  for (const locale of ["zh-CN", "en"] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`${locale} ${theme} shows the next required step and hides completed onboarding`, async ({
        page,
        context,
      }, info) => {
        let stage: "empty" | "model-ready" | "draft" | "published" = "empty";
        await mockApi(page, true, theme, true, false, { onboarding: () => stage });
        await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), locale);
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        const zh = locale === "zh-CN";
        const shot = (name: string) =>
          capture(page, info, `trim-b4-${theme}-${name}`, false, locale);
        const sidebar = page.locator(".platform-menu");
        const card = page.getByRole("region", { name: zh ? "下一步" : "Next step" });
        const create = page.locator(".agent-list-head").getByRole("button", {
          name: zh ? "新建 Agent" : "New agent",
          exact: true,
        });
        const blank = page.getByRole("menuitem", { name: zh ? "从零新建" : "Start blank" });
        const platform = sidebar.locator(".ant-menu-submenu-title");

        await page.goto("/admin/");
        await expect(page).toHaveURL(/\/admin\/agent-definitions$/u);
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(sidebar.locator(":scope > .ant-menu-item")).toHaveCount(4);
        await expect(platform).toHaveAttribute("aria-expanded", "false");
        await expect(card.getByRole("heading")).toHaveText(
          zh ? "先配置一个模型，才能新建 Agent" : "Add a model before creating your first agent",
        );
        await shot("4d-first-run");
        await create.click();
        await expect(blank).toHaveAttribute("aria-disabled", "true");
        await expect(
          page.getByRole("menuitem", { name: zh ? "导入 YAML" : "Import YAML" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await card.getByRole("link", { name: zh ? "前往配置模型" : "Configure a model" }).click();
        await expect(page).toHaveURL(/\/models$/u);

        stage = "model-ready";
        await page.goto("/admin/agent-definitions");
        await expect(card.getByRole("heading")).toHaveText(
          zh ? "新建你的第一个 Agent" : "Create your first agent",
        );
        await card.getByRole("button", { name: zh ? "新建 Agent" : "New agent" }).click();
        await expect(page).toHaveURL(/\/agent-definitions\/draft\/new$/u);

        stage = "draft";
        await page.goto("/admin/agent-definitions");
        await expect(card.getByRole("heading")).toContainText(name);
        await expect(card).toContainText(zh ? "已完成 3 / 4 步" : "3 of 4 steps done");
        const cardGrid = page.locator(".agent-card-grid");
        const longNameBtn = cardGrid.locator(".agent-card-title-btn", { hasText: longAgentName });
        await longNameBtn.hover();
        await expect(longNameBtn).toHaveAttribute("title", longAgentName);
        const nameLayout = await longNameBtn.locator("span").evaluate((element) => ({
          displayed: element.clientHeight,
          full: element.scrollHeight,
          clamp: getComputedStyle(element).webkitLineClamp,
        }));
        expect(nameLayout.clamp).toBe("2");
        expect(nameLayout.full).toBeGreaterThan(nameLayout.displayed);
        await create.click();
        await expect(blank).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(blank).toBeHidden();
        const publish = card.getByRole("button", { name: zh ? "前往发布" : "Go to publishing" });
        await expect(publish).toBeVisible();
        await expect(publish).toBeEnabled();
        await publish.click({ trial: true });
        await shot("4a-agent-list");
        await expect(cardGrid).not.toContainText(agent.id);
        await page.getByRole("button", { name: `${zh ? "管理" : "Manage"} ${name}` }).click();
        await page
          .getByRole("menuitem", { name: zh ? "复制 Agent 标识" : "Copy agent ID" })
          .click();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(agent.id);
        await publish.click();
        await expect(page).toHaveURL(/\/agent-definitions\/agent_locale\?tab=delivery$/u);

        stage = "published";
        await page.goto("/admin/agent-definitions");
        await expect(page.locator(".agent-card", { hasText: name })).toBeVisible();
        await expect(card).toHaveCount(0);
        await platform.click();
        await expect(sidebar.locator(".ant-menu-sub > .ant-menu-item")).toHaveCount(6);
        const operations = sidebar.getByRole("menuitem", {
          name: zh ? "运营" : "Operations",
          exact: true,
        });
        await operations.focus();
        await expect(operations).toBeFocused();
        await operations.press("Enter");
        await expect(page).toHaveURL(/\/operations$/u);
        await expect(
          page.getByRole("navigation", { name: zh ? "运营" : "Operations" }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: zh ? "平台状态" : "Platform status" }),
        ).toBeVisible();
        const details = page.getByRole("button", {
          name: `${zh ? "查看明细" : "View details"} ${name}`,
        });
        await expect(details).toHaveCount(0);
        await page.locator(".metric-group-trigger", { hasText: name }).click();
        await page.locator(".metric-version-row .metric-group-trigger").click();
        await expect(details).toHaveAttribute("aria-expanded", "false");
        const recent = page.locator(".platform-audit.is-preview");
        await expect(recent).toContainText(actor.displayName);
        await expect(recent).toContainText("OpenRouter");
        await expect(recent).not.toContainText(actor.userId);
        await shot("4b-operations");
        await expect(recent.getByRole("button", { name: /复制|Copy/u })).toHaveCount(0);
        await details.click();
        const collapse = page.getByRole("button", {
          name: `${zh ? "收起明细" : "Hide details"} ${name}`,
        });
        await expect(collapse).toHaveAttribute("aria-expanded", "true");
        await expect(page.locator(".metric-row-details")).toContainText(workspaceName);
        await collapse.click();
        await expect(details).toHaveAttribute("aria-expanded", "false");
      });
    }
  }

  test("legacy URLs keep the query and anchor and select their destination", async ({ page }) => {
    await mockApi(page, true, "light");
    await page.addInitScript(() => localStorage.setItem("hoox.ui-locale", "en"));
    const redirects = [
      ["start", "agent-definitions"],
      ["overview", "operations"],
      ["analytics", "operations"],
      ["users", "operations/users"],
      ["audits", "operations/audit"],
      ["integration-api-keys", "integrations"],
      ["integration-webhooks", "integrations/webhooks"],
      ["identity", "user-app", "&tab=auth"],
      ["branding", "user-app", "&tab=branding"],
    ];
    for (const [from, to, search = ""] of redirects) {
      await page.goto(`/admin/${from}?setup=1#history`);
      await expect(page).toHaveURL(new RegExp(`/admin/${to}\\?setup=1${search}#history$`));
    }
    await page.goto("/admin/access-tokens");
    await expect(page).toHaveURL(/\/admin\/access-tokens$/u);
    await expect(page.locator(".ant-menu-item-selected")).toHaveText("Admin credentials");
    await page.locator(".platform-menu").getByRole("menuitem", { name: "API access" }).click();
    await page.getByRole("link", { name: "Webhooks", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/integrations\/webhooks$/u);
    await expect(page.getByRole("link", { name: "Webhooks", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("Skill-only users land on Skill and cannot enter platform sections", async ({ page }) => {
    await mockApi(page, true, "light", true, false, { skillOnly: true });
    await page.addInitScript(() => localStorage.setItem("hoox.ui-locale", "en"));
    for (const path of ["/admin/", "/admin/overview", "/admin/integration-webhooks"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/admin\/skills$/u);
      await expect(page.locator(".platform-menu").getByRole("menuitem")).toHaveCount(1);
      await expect(
        page.getByRole("heading", { name: "Skill self-service publishing" }),
      ).toBeVisible();
    }
  });
});

test.describe("Admin trim batch 2", () => {
  for (const language of ["zh-CN", "en"] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`${language} ${theme} keeps readable names and shows the user app questions`, async ({
        page,
        context,
      }, info) => {
        await mockApi(page, true, theme);
        await page.addInitScript(
          (locale) => localStorage.setItem("hoox.ui-locale", locale),
          language,
        );
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        const zh = language === "zh-CN";
        const shot = (name: string) =>
          capture(page, info, `trim-b2-${theme}-${name}`, false, language);

        await page.goto("/admin/external-tools");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        const newDraft = page.getByRole("button", { name: zh ? "新建 MCP 草稿" : "New MCP draft" });
        await expect(newDraft).toHaveCount(1);
        await expect(page.locator('a[href$="/external-tools/http-preview"]')).toHaveCount(0);
        await shot("2a-external-tools");

        await page.goto("/admin/external-tools/http-preview");
        await expect(
          page.getByText(zh ? /预览接口仍然保留/ : /preview API is still available/),
        ).toBeVisible();
        await shot("2a-legacy-link");
        await page
          .getByRole("button", { name: zh ? "管理外部工具" : "Manage external tools" })
          .last()
          .click();
        await expect(newDraft).toBeVisible();

        await page.goto(`/admin/agent-definitions/${agent.id}?tab=config`);
        await expect(
          page.getByRole("region", {
            name: zh ? "工作台展示预览" : "User app preview",
          }),
        ).toHaveCount(0);
        await page
          .locator(".agent-cap-row", { hasText: zh ? "建议问题" : "Suggested questions" })
          .locator(".agent-cap-act")
          .click();
        const questionInputs = page.locator(".agent-question-drawer-row input");
        await expect(questionInputs).toHaveCount(questions.length);
        for (const [index, question] of questions.entries()) {
          await expect(questionInputs.nth(index)).toHaveValue(question);
        }
        await shot("2b-workspace-preview");

        await page.goto("/admin/user-app?tab=branding");
        await page.getByRole("button", { name: zh ? "预览" : "Preview", exact: true }).click();
        const brand = page.getByRole("region", { name: zh ? "品牌预览" : "Brand preview" });
        await expect(brand).toContainText("Hoox");
        await expect(brand).not.toContainText(name);
        await expect(brand).not.toContainText(legacyWelcome);
        await brand.scrollIntoViewIfNeeded();
        await shot("2b-brand-preview");

        await page.goto("/admin/integration-api-keys");
        await expect(page.getByText(workspaceName, { exact: true }).first()).toBeVisible();
        await expect(page.locator("main")).not.toContainText("tenant_locale");
        await shot("2c-api-keys");
        const copySpace = page.getByRole("button", {
          name: zh ? "复制空间标识" : "Copy workspace ID",
        });
        await copySpace.click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe("tenant_locale");
        await page.getByRole("combobox", { name: zh ? "选择空间" : "Select workspace" }).click();
        await page
          .locator(".ant-select-item-option")
          .filter({ hasText: zh ? "未知空间" : "Unknown workspace" })
          .click();
        await expect(page.locator("main")).not.toContainText("tenant_locale_missing_name");
        await copySpace.click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe("tenant_locale_missing_name");

        await page.goto("/admin/users");
        await expect(page.getByText(actor.displayName, { exact: true }).last()).toBeVisible();
        await expect(page.getByText(zh ? "未知用户" : "Unknown user")).toBeVisible();
        await expect(page.locator(".user-list")).not.toContainText("user_locale");
        await shot("2d-users");
        const userRow = page.getByRole("row").filter({ hasText: actor.email });
        await userRow.getByRole("button", { name: zh ? "复制用户标识" : "Copy user ID" }).click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe(actor.userId);
      });
    }
  }
});

test.describe("Admin trim batch 3", () => {
  for (const [language, theme] of [
    ["zh-CN", "light"],
    ["zh-CN", "dark"],
    ["en", "light"],
    ["en", "dark"],
  ] as const) {
    test(`${language} ${theme} opens legacy sections and supports verification and delivery`, async ({
      page,
      context,
    }, info) => {
      const { revision } = await mockApi(page, true, theme);
      await page.addInitScript(
        (locale) => localStorage.setItem("hoox.ui-locale", locale),
        language,
      );
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const zh = language === "zh-CN";
      const detail = `/admin/agent-definitions/${agent.id}`;
      const userAppOrigin = "https://app.hooxing.cv";
      await page.route(`**${detail}**`, async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        expect(html).toContain('<meta name="hoox-user-origin" content="" />');
        await route.fulfill({
          response,
          body: html.replace(
            '<meta name="hoox-user-origin" content="" />',
            `<meta name="hoox-user-origin" content="${userAppOrigin}" />`,
          ),
        });
      });
      const configuration = zh ? "配置" : "Configuration";
      const verify = zh ? "评测" : "Evaluations";
      const delivery = zh ? "发布与交付" : "Publish & deliver";
      const runs = zh ? "运行记录" : "Runs";
      const shot = (name: string) =>
        capture(page, info, `trim-b3-${theme}-${name}`, false, language);

      await page.goto(`${detail}?tab=overview`);
      const header = page.locator(".agent-workspace-bar");
      await expect(header).toContainText(name);
      await expect(header).not.toContainText(agent.id);
      await expect(header).not.toContainText("Reviews incidents and prepares updates");
      await expect(page.getByRole("tab")).toHaveText([configuration, verify, runs, delivery]);
      await expect(page.locator(".agent-adv-card")).not.toHaveAttribute("open", "");
      await shot("configuration");
      await header.getByRole("button", { name: zh ? "更多操作" : "More actions" }).click();
      await page.getByRole("menuitem", { name: zh ? "复制 Agent 标识" : "Copy agent ID" }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(agent.id);

      // 右侧试跑发消息
      const message = "Prepare a regional escalation brief for the distribution center closure.";
      await page.locator(".agent-chat-inbox textarea").fill(message);
      await page.route("**/playground/runs", (route) =>
        route.fulfill({
          json: {
            data: { tenantId: "tenant_locale", runId: "run_locale", threadId: "thread_locale" },
          },
        }),
      );
      const request = page.waitForRequest((request) => request.url().endsWith("/playground/runs"));
      await page.getByRole("button", { name: zh ? "发送" : "Send", exact: true }).click();
      expect((await request).postDataJSON()).toEqual({
        definitionId: agent.id,
        revisionId,
        message,
        mocks: {},
      });

      await page.goto(`${detail}?tab=tools&revisionId=${revisionId}`);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(configuration);
      await expect(page.locator(".agent-drawer")).toBeVisible();

      await page.goto(`${detail}?tab=evaluations&revisionId=${revisionId}`);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(verify);
      await page.getByRole("button", { name: zh ? "发起评测" : "Start evaluation" }).click();
      // 这个 Agent 没测过任何评测集，不预选，由用户自己选。
      await page
        .getByRole("combobox", { name: zh ? "选择评测集" : "Choose an evaluation suite" })
        .click();
      await page.locator(".ant-select-item-option").first().click();
      const launchForm = page.locator(".ev-launch-advanced");
      const concurrency = launchForm.getByRole("spinbutton", {
        name: zh ? "单批次最大并发" : "Max concurrency per batch",
        includeHidden: true,
      });
      const advanced = launchForm.locator("summary");
      await expect(advanced).toHaveText(zh ? "高级设置" : "Advanced settings");
      await expect(concurrency).toBeHidden();
      await shot("verification");
      await advanced.press("Enter");
      await expect(concurrency).toBeVisible();
      await expect(concurrency).toHaveValue("4");
      const preview = page.waitForRequest((request) => {
        if (!request.url().endsWith("/batch-preview")) return false;
        return request.postDataJSON().maxConcurrency === 6;
      });
      await concurrency.fill("6");
      await preview;
      await advanced.press("Enter");
      await expect(concurrency).toBeHidden();

      await page.goto(`${detail}?tab=versions`);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(delivery);
      const endpoint = new URL("/api/v1/threads", page.url()).href;
      await expect(page.locator(".agent-delivery-example")).toHaveCount(0);
      await page.getByRole("button", { name: zh ? "调用示例" : "API example" }).click();
      await expect(page.locator(".agent-delivery-example")).toContainText(endpoint);
      await expect(page.locator(".agent-delivery-example")).toContainText("YOUR_AGENT_ID");
      await expect(page.locator(".agent-delivery-example")).toContainText("Idempotency-Key");
      await expect(page.locator(".agent-delivery-example")).toContainText('"title"');
      await expect(page.locator(".agent-delivery-example")).not.toContainText(agent.id);
      const copyLink = page.getByRole("button", {
        name: zh ? "复制用户端地址" : "Copy user app URL",
      });
      const userAppUrl = `${userAppOrigin}/`;
      const address = page.locator(".agent-delivery-address");
      await expect(address.locator("code")).toHaveText(userAppUrl);
      await expect(address.getByRole("link")).toHaveAttribute("href", userAppUrl);
      const revisionNotes = page.locator(".agent-notes-banner");
      await expect(revisionNotes).not.toContainText("sha256:");
      await expect(revisionNotes).not.toContainText(revision.digest.slice(0, 12));
      const copyDigest = revisionNotes.getByRole("button", {
        name: zh ? "复制版本摘要" : "Copy version digest",
      });
      await expect(copyDigest).toBeVisible();
      await shot("delivery");
      await copyLink.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(userAppUrl);
      await copyDigest.click();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(revision.digest);
      // 不含空格的长版本说明在版本卡内换行，不横跨到对比列。
      const note = page.locator(".agent-rev-item-notes").first();
      await note.evaluate((element) => {
        element.textContent = "release_summary_".repeat(8);
      });
      expect(
        await note.evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(0);
    });
  }
  test("publishes the draft, switches the user app, and exports the released YAML", async ({
    page,
  }, info) => {
    const { data, revisionSummary, draft } = await mockApi(page, true, "light", true, true);
    await page.addInitScript(() => localStorage.setItem("hoox.ui-locale", "zh-CN"));
    const revisionsPath = `/v1/admin/control/agent-definitions/${agent.id}/revisions`;
    const draftPath = `${revisionsPath}/${draft.id}`;
    const appPath = "/v1/admin/control/user-app";
    data[appPath] = {
      enabled: true,
      agentDefinitionId: "agent_default",
      generation: 7,
      agent: {
        id: "agent_default",
        displayName: "Hoox 默认助手",
        description: "帮助团队核对公开资料、整理内部会议纪要、回答通用问题。",
        suggestedQuestions: [],
      },
    };
    await page.route(`**${draftPath}/publish`, (route) => {
      expect(route.request().postDataJSON()).toEqual({ expectedGeneration: agent.generation });
      const published = { ...agent, generation: agent.generation + 1, currentRevisionId: draft.id };
      const { content, ...metadata } = draft;
      data[draftPath] = { ...draft, status: "published" };
      data[revisionsPath] = {
        definition: published,
        items: [
          { ...metadata, displayName: content.displayName, status: "published" },
          revisionSummary,
        ],
      };
      return route.fulfill({ json: { data: published } });
    });
    await page.route(`**${appPath}`, (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      expect(route.request().postDataJSON()).toMatchObject({
        enabled: true,
        expectedGeneration: 7,
        agentDefinitionId: agent.id,
      });
      data[appPath] = {
        enabled: true,
        agentDefinitionId: agent.id,
        generation: 8,
        agent: {
          id: agent.id,
          displayName: name,
          description: draft.content.description,
          suggestedQuestions: questions,
        },
      };
      return route.fulfill({ json: { data: data[appPath] } });
    });
    await page.route(`**${draftPath}/export`, (route) =>
      route.fulfill({
        contentType: "application/yaml",
        body: "schemaVersion: 1\n",
      }),
    );

    await page.goto(`/admin/agent-definitions/${agent.id}?tab=delivery`);
    const header = page.locator(".agent-workspace-bar");
    await expect(header).toContainText("第 14 版");
    await expect(header).toContainText("草稿");
    await expect(page.getByRole("combobox", { name: "当前查看版本" })).toContainText("第 14 版");
    await expect(page.getByRole("combobox", { name: "对比版本" })).toContainText("第 13 版");
    await capture(page, info, "trim-b3-light-before-publish", false, "zh-CN");
    await header.getByRole("button", { name: "发布第 14 版" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "确认发布" }).click();
    await expect(header).toContainText("第 14 版");
    await expect(header).toContainText("线上");
    await expect(header).not.toContainText("草稿");
    await expect(page.getByRole("tab", { name: "发布与交付", selected: true })).toBeVisible();
    await expect(page.locator(".agent-delivery-address code")).toHaveText(
      new URL("/app", page.url()).href,
    );

    const bind = page.getByRole("button", { name: "设为用户端 Agent" });
    await expect(bind).toBeEnabled();
    await bind.click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /确认切换为/u })
      .click();
    await expect(page.locator(".agent-delivery-channels")).toContainText("使用中");
    await header.scrollIntoViewIfNeeded();
    await capture(page, info, "trim-b3-light-after-publish", false, "zh-CN");
    const exported = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出此版本 YAML" }).click();
    expect((await exported).suggestedFilename()).toContain(draft.id);
  });
});

test.describe("Admin language", () => {
  test.use({ locale: "en-US", timezoneId: "UTC", actionTimeout: 10000 });

  test("sign-in keeps form input and shows HTTP status for an unknown error", async ({ page }) => {
    await mockApi(page, false, "light");
    await page.goto("/admin/");
    await expect(page.getByRole("heading", { name: "Admin sign-in" })).toBeVisible();
    const email = page.getByRole("textbox", { name: "Admin email" });
    await email.fill(actor.email);
    await chooseLanguage(page, "中文");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("textbox", { name: "管理员邮箱" })).toHaveValue(actor.email);
    await chooseLanguage(page, "English");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.getByLabel("Password", { exact: true }).fill("fixture-only-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("HTTP 401");
    await expect(page.getByText("内部诊断，不应出现在英文界面。")).toHaveCount(0);
  });

  test("language does not change draft or Playground request bodies", async ({ page }) => {
    const instructions = "Preserve time zones and cite the original reports.";
    const message = "Summarize the December incident.";
    await mockApi(page, true, "light");
    const drafts = [];
    const runs = [];
    for (const language of ["English", "中文"] as const) {
      await page.goto("/admin/agent-definitions/draft/new");
      await chooseLanguage(page, "English");
      const editor = page.locator(".agent-split-cfg");
      await editor.locator("input.agent-name-input").fill("Incident reviewer");
      await editor.locator("textarea.agent-desc-input").fill("Review operational incidents.");
      const prompt = editor.locator("textarea.agent-instr-textarea");
      await prompt.fill(instructions);
      await chooseLanguage(page, language);
      await expect(prompt).toHaveValue(instructions);
      const draftRequest = page.waitForRequest(
        (request) => request.url().endsWith("/agent-definitions") && request.method() === "POST",
      );
      await page
        .locator(".agent-workspace-bar")
        .getByRole("button", {
          name: language === "English" ? "Save" : "保存",
          exact: true,
        })
        .click();
      const { id, revisionId: draftVersionId, ...savedDraft } = (await draftRequest).postDataJSON();
      expect(id).toMatch(/^agent_/u);
      expect(draftVersionId).toMatch(/^agent_revision_/u);
      drafts.push(savedDraft);

      await page.goto("/admin/playground");
      await chooseLanguage(page, "English");
      await page.getByRole("combobox", { name: "Agent", exact: true }).selectOption(agent.id);
      await page.getByRole("combobox", { name: "Version", exact: true }).click();
      await page.locator('.admin-dropdown-popover [role="option"]').first().click();
      await page.getByRole("textbox", { name: "User message" }).fill(message);
      await chooseLanguage(page, language);
      const runRequest = page.waitForRequest(
        (request) => request.url().endsWith("/playground/runs") && request.method() === "POST",
      );
      await page
        .getByRole("button", {
          name: language === "English" ? "Start run" : "发起运行",
          exact: true,
        })
        .click();
      runs.push((await runRequest).postDataJSON());
    }
    expect(drafts[0]).toMatchObject({ content: { operatorInstructions: instructions } });
    expect(drafts[0]).toEqual(drafts[1]);
    expect(runs).toEqual(
      Array.from({ length: 2 }, () => ({ definitionId: agent.id, revisionId, message, mocks: {} })),
    );
  });

  test("390px: the user app shortcut still opens settings when the app is off", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockApi(page, true, "light", false);
    await page.goto("/admin/overview");
    const header = page.locator(".platform-header");
    const appShortcut = header.getByRole("button", { name: "User app is off" });
    await expect(appShortcut).toBeVisible();
    await expect(header.getByRole("button", { name: /^Switch theme/u })).toBeVisible();
    await expect(header.getByRole("button", { name: "Sign out" })).toBeVisible();
    await appShortcut.click();
    await expect(page).toHaveURL(/\/admin\/user-app$/u);
    await expect(page.getByRole("heading", { name: "User app settings" })).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    for (const width of [1440, 390]) {
      test(`${width}px, ${theme}: successful evaluation in the publish dialog`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await mockApi(page, true, theme, true, true);
        await page.goto(`/admin/agent-definitions/${agent.id}?tab=versions`);
        await page.getByRole("button", { name: "Publish this version", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Publish version 14 draft" });
        const alert = dialog.getByRole("alert");
        await expect(alert).toContainText("Latest “Incident review checks”: passed 3/3 (100.0%)");
        await expect(alert).toHaveClass(/ant-alert-success/u);
        await expect(dialog.getByRole("button", { name: "Publish", exact: true })).toBeEnabled();
        await capture(page, info, `${width}-${theme}-publish-dialog`, false);
      });

      test(`${width}px, ${theme}: sign-in`, async ({ page }, info) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await mockApi(page, false, theme);
        await page.goto("/admin/");
        await expect(page.getByRole("heading", { name: "Admin sign-in" })).toBeVisible();
        await capture(page, info, `${width}-${theme}-login`);
      });

      test(`${width}px, ${theme}: workspace routes and long model names`, async ({
        page,
      }, info) => {
        test.setTimeout(150000);
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await mockApi(page, true, theme);
        for (const [route, title] of mainPages) {
          await page.goto(`/admin/${route}`);
          await expect(page).toHaveTitle(`${title} · Hoox admin console`);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(page.locator("html")).toHaveAttribute("lang", "en");
          await expect(page.getByRole("button", { name: /^Switch theme/u })).toBeVisible();
          await expect(page).toHaveURL(new RegExp(`/admin/${route.split("?")[0]}`));
          await expect(page.locator(".platform-content").first()).toBeVisible();
          if (width === 390) {
            if (route.startsWith("agent-definitions/")) {
              await expect(page.locator(".agent-workspace-bar")).toBeVisible();
            } else {
              await expect(page.getByRole("button", { name: "Expand navigation" })).toBeVisible();
              const breadcrumb = page.locator(".platform-breadcrumb strong");
              if (await breadcrumb.count()) {
                const height = await breadcrumb.first().evaluate((element) => element.clientHeight);
                expect(height, route).toBeLessThanOrEqual(22);
              }
              await expect
                .poll(
                  () =>
                    page.locator(".platform-header-actions").evaluate((container) => {
                      const bounds = container.getBoundingClientRect();
                      const controls = [...container.children].map((element) =>
                        element.getBoundingClientRect(),
                      );
                      const first = controls[0];
                      if (!first) return [];
                      const center = first.top + first.height / 2;
                      return controls.map(
                        (control) =>
                          control.left >= bounds.left - 1 &&
                          control.right <= bounds.right + 1 &&
                          Math.abs(control.top + control.height / 2 - center) <= 1,
                      );
                    }),
                  { message: route },
                )
                .toEqual([true, true, true, true]);
            }
          }
          if (route === "evaluations/launch")
            await expect(
              page.getByRole("heading", { name: /start evaluation|发起评测/i }),
            ).toBeVisible();
          if (route === "agent-definitions")
            await expect(page.getByText(name, { exact: true })).toBeVisible();
          if (route === "evaluations/suite_locale")
            await expect(page.getByRole("heading", { name: suiteName })).toBeVisible();
          if (route === "evaluations/suite_locale/cases")
            await expect(page.getByRole("button", { name: caseName, exact: true })).toBeVisible();
          if (route.includes("trace=run_locale")) {
            await expect(page.getByText("模型服务不可用，内部诊断。", { exact: true })).toHaveCount(
              0,
            );
          }
          if (route === "models")
            await expect(page.getByText("OpenRouter", { exact: true }).first()).toBeVisible();
          if (route === "user-app")
            await expect(
              page.locator(".platform-content").getByText(name, { exact: true }).first(),
            ).toBeVisible();
          if (route === "user-app?tab=features")
            await expect(
              page.getByText("Team creation permissions and limits", { exact: true }),
            ).toBeVisible();
          if (route.startsWith("user-app"))
            await expect(page.getByText(/HTTP 502/u)).toHaveCount(0);
          if (route === "integrations")
            await expect(
              page.getByText("Incident reporting service", { exact: true }),
            ).toBeVisible();
          if (route === "integrations/webhooks")
            await expect(page.getByText("Incident status updates", { exact: true })).toBeVisible();
          await capture(page, info, `${width}-${theme}-${route.replace(/[/?=]/gu, "-")}`);
        }
        await page.goto("/admin/models");
        await page.getByRole("button", { name: "Edit OpenRouter" }).click();
        await page.getByRole("button", { name: /advanced settings/i }).click();
        const providerName = page.locator('input[data-mc-field="displayName"]:visible').first();
        await providerName.fill("OpenRouter international operations");
        await chooseLanguage(page, "中文");
        await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(providerName).toHaveValue("OpenRouter international operations");
        await chooseLanguage(page, "English");
        await expect(page.locator("html")).toHaveAttribute("lang", "en");
        await expect(providerName).toHaveValue("OpenRouter international operations");
        await page.getByRole("button", { name: "Fetch available models" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(selectedModel?.id ?? "")).toBeVisible();
        await capture(page, info, `${width}-${theme}-model-discovery`);
      });
    }
  }
});

for (const language of ["zh-CN", "en"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`runtime config · ${language} · ${theme}`, async ({ page }, info) => {
      const { data } = await mockApi(page, true, theme);
      await page.addInitScript((value) => localStorage.setItem("hoox.ui-locale", value), language);
      const zh = language === "zh-CN";
      data["/v1/admin/control/access"] = { allowed: true, actor, canTransferRuntimeConfig: true };
      const file = JSON.stringify({ version: 1 });
      const token = "a".repeat(64);
      let applied = 0;
      const items = [
        {
          kind: "model",
          change: "modify",
          name: zh ? "OpenRouter · 国际物流异常研判与多语种客户沟通中心" : `OpenRouter · ${name}`,
          models: longModels.length,
        },
        {
          kind: "title",
          change: "add",
          name: zh
            ? "DeepSeek · 跨境供应链事件跟进与会话标题归纳"
            : "DeepSeek · Cross-border incident handover and conversation summaries",
          models: 2,
        },
        {
          kind: "memory",
          change: "same",
          name: zh
            ? "Mem0 · 客户支持与承运商协作偏好"
            : "Mem0 · Customer support and carrier collaboration preferences",
        },
        { kind: "settings", change: "modify", concurrency: { worker: 24, user: 4 } },
        {
          kind: "e2b",
          change: "add",
          name: zh
            ? "E2B · 亚太区履约时效分析与库存调度"
            : "E2B · Asia Pacific fulfillment lead times and inventory planning",
          weight: 70,
        },
        {
          kind: "tencent-ags",
          change: "same",
          name: zh
            ? "腾讯云 AGS · 华东分拨中心运力与线路规划"
            : "Tencent Cloud AGS · East China distribution and route planning",
          weight: 30,
        },
        { kind: "routing", change: "modify", weighted: true },
        {
          kind: "web",
          change: "modify",
          web: { enabled: true, searchProvider: "tavily", fetchProvider: "deepseek" },
        },
      ];
      await page.route("**/control/runtime-config/*", (route) => {
        const request = route.request();
        const send = (result: unknown) => route.fulfill({ json: { data: result } });
        if (request.url().endsWith("/export")) return send({ file });
        if (request.url().endsWith("/preview")) {
          if (request.postDataJSON().file !== file)
            return send({
              status: "keyMismatch",
              items: [
                { kind: "model", change: "credential" },
                { kind: "e2b", change: "credential" },
                { kind: "tavily", change: "credential" },
              ],
            });
          return send({ status: "ready", items, token });
        }
        expect(request.postDataJSON()).toEqual({ file, token });
        applied++;
        return send({ status: "applied", items });
      });
      await page.goto("/admin/runtime-config");
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: zh ? "导出 JSON" : "Export JSON" }).click();
      const saved = await download;
      const input = page.locator(".runtime-transfer input");
      const confirm = page.getByRole("button", { name: zh ? "确认导入" : "Confirm import" });
      await input.setInputFiles({
        name: "other.json",
        mimeType: "application/json",
        buffer: Buffer.from("{}"),
      });
      await expect(page.getByRole("alert")).toContainText(zh ? "已阻止导入" : "Import is blocked");
      await expect(confirm).toHaveCount(0);
      if (theme === "dark") await capture(page, info, "runtime-config-locked", true, language);
      await input.setInputFiles(await saved.path());
      await expect(confirm).toBeEnabled();
      await expect(page.locator(".runtime-transfer li")).toHaveCount(items.length);
      await page.evaluate(() => document.fonts.ready);
      await capture(page, info, `runtime-config-${theme}`, true, language);
      expect(applied).toBe(0);
      await confirm.click();
      await expect(page.locator(".runtime-transfer [role=status]")).toContainText(
        zh ? "导入完成" : "Import complete",
      );
      expect(applied).toBe(1);
    });
  }
}

test("audit reasons stay on one line until expanded", async ({ page }) => {
  await mockApi(page, true, "light");
  await page.addInitScript(() => localStorage.setItem("hoox.ui-locale", "zh-CN"));
  const reason = `模型连接测试失败：HTTP 401（API Key 无效或未授权）：${"上游返回的详细错误说明。".repeat(8)}`;
  const item = {
    action: "test_connection",
    objectKey: "openrouter",
    actorUserId: actor.userId,
    outcome: "failed",
    createdAt: date,
  };
  await page.route("**/v1/admin/control/audits*", (route) =>
    route.fulfill({
      json: {
        version: "v1",
        requestId: "request_fixture",
        data: {
          items: [
            { ...item, auditId: "audit_long", reason },
            { ...item, auditId: "audit_short", reason: "模型文本请求测试成功" },
          ],
        },
      },
    }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin/operations/audit");
  const text = page.locator(".audit-reason > span").first();
  const height = () => text.evaluate((element) => element.getBoundingClientRect().height);
  await expect(text).toHaveText(reason);
  const collapsed = await height();
  expect(collapsed).toBeLessThan(30);
  // 放得下的原因不给展开按钮。
  await expect(page.getByRole("button", { name: "展开" })).toHaveCount(1);
  await page.getByRole("button", { name: "展开" }).click();
  expect(await height()).toBeGreaterThan(collapsed);
});
