import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AdminAgentDefinitionList,
  AgentDefinitionDto,
  AgentRevisionDto,
} from "@hoox/protocol";
import { createPiModelCatalog } from "@hoox/protocol/pi-model-catalog";
import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { expect, type Page, test, type TestInfo } from "@playwright/test";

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
  const revisionSummary = { ...revisionMetadata, displayName: revisionContent.displayName };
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
      passRateDelta: _delta,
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

function chooseLanguage(page: Page, language: "中文" | "EN") {
  return page
    .locator(".ui-language-switch")
    .getByRole("button", { name: language, exact: true })
    .click();
}

const mainPages = [
  ["start", "Get started"],
  ["overview", "Overview"],
  ["analytics", "Analytics"],
  ["agent-definitions", "Agents"],
  ["agent-definitions/draft/new", "Agents"],
  ["agent-definitions/agent_locale", "Agents"],
  ["agent-definitions/agent_locale?tab=config", "Agents"],
  ["agent-definitions/agent_locale?tab=tools", "Agents"],
  ["agent-definitions/agent_locale?tab=versions", "Agents"],
  ["agent-definitions/agent_locale?tab=evaluations", "Agents"],
  ["evaluations", "Evaluations"],
  ["evaluations/launch", "Evaluations"],
  ["evaluations/suite_locale", "Evaluations"],
  ["evaluations/suite_locale/cases", "Evaluations"],
  ["evaluations/suite_locale/launch", "Evaluations"],
  ["playground", "Playground"],
  ["runs", "Runs"],
  ["runs/tenant_locale/run_locale", "Runs"],
  ["user-app", "User app"],
  ["user-app?tab=auth", "User app"],
  ["user-app?tab=features", "User app"],
  ["user-app?tab=branding", "User app"],
  ["models", "Models"],
  ["memory", "Memory"],
  ["sandboxes", "Sandboxes"],
  ["web-tools", "Web tools"],
  ["external-tools", "External tools"],
  ["external-tools/http-preview", "External tools"],
  ["skills", "Skills"],
  ["settings", "Run settings"],
  ["users", "Users"],
  ["audits", "Audit log"],
  ["access-tokens", "Admin access tokens"],
  ["integration-api-keys", "API keys"],
  ["integration-webhooks", "Webhooks"],
] as const;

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
        await page
          .getByRole("button", { name: zh ? "编辑为新草稿" : "Edit as new draft" })
          .first()
          .click();
        const preview = page.getByRole("region", {
          name: zh ? "工作台展示预览" : "User app preview",
        });
        await expect(preview.locator(".agent-wb-question-item")).toHaveText(questions);
        await expect(preview).not.toContainText(name);
        await expect(preview).not.toContainText(legacyWelcome);
        await preview.scrollIntoViewIfNeeded();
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
      const verify = zh ? "验证" : "Verify";
      const delivery = zh ? "发布与交付" : "Publish & deliver";
      const shot = (name: string) =>
        capture(page, info, `trim-b3-${theme}-${name}`, false, language);

      await page.goto(`${detail}?tab=overview`);
      const header = page.locator(".agent-detail-head");
      await expect(header.getByRole("heading", { name })).toBeVisible();
      await expect(header).not.toContainText(agent.id);
      await expect(header).not.toContainText("Reviews incidents and prepares updates");
      const copyIdLabel = zh ? "复制 Agent 标识" : "Copy agent ID";
      const copyId = header.getByRole("button", { name: copyIdLabel });
      await expect(copyId).toHaveText(copyIdLabel);
      await expect(page.getByRole("tab")).toHaveText([configuration, verify, delivery]);
      const edit = header.getByRole("button", { name: zh ? "编辑为新草稿" : "Edit as new draft" });
      await edit.click();
      await expect(header.locator("button[type=submit]")).toHaveCount(0);
      await expect(page.locator(".agent-save-dock button[type=submit]")).toHaveCount(1);
      await expect(page.locator(".agent-edit-advanced")).not.toHaveAttribute("open", "");
      await shot("configuration");
      await copyId.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(agent.id);

      await page.goto(`${detail}?tab=tools&revisionId=${revisionId}`);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(configuration);
      await expect(page.locator("#agent-sec-tools")).toBeInViewport();

      await page.goto(`${detail}?tab=evaluations&revisionId=${revisionId}`);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(verify);
      await expect(page.locator(".agent-verify-playground select")).toHaveValue(revisionId);
      const launchForm = page.locator(".agent-eval-launch-form");
      const concurrency = launchForm.getByRole("spinbutton", {
        name: zh ? "最大并发数" : "Max concurrency",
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
      const message = "Prepare a regional escalation brief for the distribution center closure.";
      await page.getByRole("textbox", { name: zh ? "用户消息" : "User message" }).fill(message);
      await page.route("**/playground/runs", (route) =>
        route.fulfill({
          json: {
            data: { tenantId: "tenant_locale", runId: "run_locale", threadId: "thread_locale" },
          },
        }),
      );
      const request = page.waitForRequest((request) => request.url().endsWith("/playground/runs"));
      await page.getByRole("button", { name: zh ? "发起运行" : "Start run" }).click();
      expect((await request).postDataJSON()).toEqual({
        definitionId: agent.id,
        revisionId,
        message,
        mocks: {},
      });
      await expect(page.locator(".playground-trace-caption")).toBeVisible();

      await page.goto(`${detail}?tab=versions`);
      await expect(page.getByRole("tab", { selected: true })).toHaveText(delivery);
      const endpoint = new URL("/api/v1/threads", page.url()).href;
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
    });
  }
  test("publishes the draft, switches the user app, and exports the released YAML", async ({
    page,
  }, info) => {
    const { data, revision, revisionSummary, draft } = await mockApi(
      page,
      true,
      "light",
      true,
      true,
    );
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
    const header = page.locator(".agent-detail-head");
    await expect(header).toContainText("草稿 v14 · 待发布");
    await expect(page.getByLabel("当前查看版本")).toHaveValue(draft.id);
    await expect(page.getByLabel("对比版本")).toHaveValue(revision.id);
    await capture(page, info, "trim-b3-light-before-publish", false, "zh-CN");
    await header.getByRole("button", { name: "发布第 14 版" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "确认发布" }).click();
    await expect(header).toContainText("第 14 版线上");
    await expect(header).not.toContainText("待发布");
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
    await chooseLanguage(page, "EN");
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
    for (const language of ["EN", "中文"] as const) {
      await page.goto("/admin/agent-definitions/draft/new");
      await chooseLanguage(page, "EN");
      const editor = page.locator(".agent-config-layout");
      await editor.locator('input[id$="-display-name"]').fill("Incident reviewer");
      await editor.locator('textarea[id$="-description"]').fill("Review operational incidents.");
      const prompt = editor.locator('textarea[id$="-instructions"]');
      await prompt.fill(instructions);
      await chooseLanguage(page, language);
      await expect(prompt).toHaveValue(instructions);
      const draftRequest = page.waitForRequest(
        (request) => request.url().endsWith("/agent-definitions") && request.method() === "POST",
      );
      await page
        .getByRole("button", {
          name: language === "EN" ? "Save as version 1 draft" : "保存为第 1 版草稿",
          exact: true,
        })
        .click();
      const { id, revisionId: draftVersionId, ...savedDraft } = (await draftRequest).postDataJSON();
      expect(id).toMatch(/^agent_/u);
      expect(draftVersionId).toMatch(/^agent_revision_/u);
      drafts.push(savedDraft);

      await page.goto("/admin/playground");
      await chooseLanguage(page, "EN");
      await page.getByRole("combobox", { name: "Agent", exact: true }).selectOption(agent.id);
      await page.getByRole("combobox", { name: "Version", exact: true }).selectOption(revisionId);
      await page.getByRole("textbox", { name: "User message" }).fill(message);
      await chooseLanguage(page, language);
      const runRequest = page.waitForRequest(
        (request) => request.url().endsWith("/playground/runs") && request.method() === "POST",
      );
      await page
        .getByRole("button", { name: language === "EN" ? "Start run" : "发起运行", exact: true })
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
    await expect(header.getByRole("combobox", { name: "Appearance" })).toBeVisible();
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
        await expect(alert).toContainText(
          "“Incident review checks” run passed everything (3/3 · 100.0%)",
        );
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
          await expect(page.getByRole("combobox", { name: "Appearance" })).toBeVisible();
          await expect(page).toHaveURL(new RegExp(`/admin/${route.split("?")[0]}`));
          await expect(page.locator(".platform-content").first()).toBeVisible();
          if (width === 390) {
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
              .toEqual([true, true, true, true, true]);
          }
          if (route === "evaluations/launch")
            await expect(
              page.getByText(/preflight|pre-check|evaluation run/i).first(),
            ).toBeVisible();
          if (route === "agent-definitions")
            await expect(page.getByText(name, { exact: true })).toBeVisible();
          if (route === "evaluations/suite_locale")
            await expect(page.getByRole("heading", { name: suiteName })).toBeVisible();
          if (route === "evaluations/suite_locale/cases")
            await expect(
              page.getByRole("textbox", { name: "Test case name case_locale" }),
            ).toHaveValue(caseName);
          if (route === "runs/tenant_locale/run_locale") {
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
          if (route === "integration-api-keys")
            await expect(
              page.getByText("Incident reporting service", { exact: true }),
            ).toBeVisible();
          if (route === "integration-webhooks")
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
        await chooseLanguage(page, "EN");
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
