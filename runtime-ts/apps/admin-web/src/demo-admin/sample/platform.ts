import { date } from "@hoox/landing-demo/story";
import { modelName, modelRevisions, overview } from "../../landing-preview/admin-data.js";
import { tr } from "../text.js";
import { agentId, agentList, agentNames, currentRevision, owner } from "./agents.js";

export const access = {
  canManageHttpTools: true,
  allowed: true,
  actor: { userId: "operations", displayName: owner },
};

const bound = agentList.items[0]!;
export const userApp = {
  enabled: true,
  agentDefinitionId: agentId,
  generation: 1,
  agent: {
    id: agentId,
    displayName: agentNames[bound.definition.id]!,
    description: currentRevision.content.description,
    welcomeMessage: currentRevision.content.welcomeMessage,
    suggestedQuestions: currentRevision.content.suggestedQuestions,
  },
};

export const audits = {
  items: [
    {
      auditId: "audit-model-publish",
      actorUserId: "operations",
      objectKind: "model_provider",
      objectKey: "deepseek",
      revision: 3,
      action: "publish",
      reason: tr("切换默认模型", "Change the default model"),
      outcome: "succeeded",
      createdAt: "2026-12-09T06:00:00.000Z",
    },
  ],
};

export const userAppFeatures = {
  generation: 1,
  features: {
    teams: true,
    personalization: true,
    cloudDrive: true,
    scheduledTasks: true,
    skillCenter: false,
  },
  team: { maxTeamsPerCreator: 3, maxMembersPerTeam: 50, creationMode: "all", creatorUserIds: [] },
  mail: { configured: true, configurationPath: "/user-app?tab=auth" },
};

export const branding = {
  generation: 2,
  configuration: {
    productName: tr("青行运营台", "RideOps"),
    logoDataUrl: null,
    primaryColor: null,
    footerLinks: [],
    hiddenModules: [],
  },
};

export const identity = {
  versionToken: 1,
  emailPasswordEnabled: true,
  emailVerificationEnabled: true,
  emailFromAddress: "no-reply@rideops.example",
  emailFromName: tr("青行运营台", "RideOps"),
  smtpHost: "smtp.rideops.example",
  smtpPort: 465,
  smtpSecure: true,
  smtpPasswordConfigured: true,
  registrationEnabled: false,
  phoneEnabled: false,
  smsWebhookSecretConfigured: false,
  providers: ["google", "github", "wechat", "qq"].map((key) => ({
    key,
    enabled: false,
    clientId: "",
    secretConfigured: false,
  })),
};

export const usage = {
  inputTokens: 1_842_300,
  outputTokens: 316_800,
  cacheReadTokens: 1_106_000,
  cacheWriteTokens: 92_400,
  outputTokensPerSecond: 58.4,
  cacheHitRate: 0.61,
  models: [modelName, "DeepSeek V4 Flash"],
};

export const controlOverview = {
  ...overview,
  statistics: {
    generatedAt: date,
    users: { total: 186, registered24h: 4, active7d: 97, disabled: 2 },
    conversations: { total: 2_914, created24h: 63, active24h: 88, archived: 402 },
    runs: {
      total: 11_380,
      queued: 1,
      running: 3,
      succeeded24h: 412,
      failed24h: 9,
      cancelled24h: 5,
    },
    dispatch: { pending: 1, claimed: 3 },
    sandboxes: { active: 6, paused: 14, cleanupPending: 0 },
    memory: { pending: 2, failed: 0 },
    automations: { active: 23, failedOccurrences24h: 1 },
    skills: { published: 12, installed: 148 },
    modelUsage24h: usage,
  },
  deploymentSettings: [],
};

export function agentMetrics() {
  return {
    items: agentList.items.map(({ definition, revision }, index) => {
      const runCount = [268, 119, 25][index] ?? 12;
      const failedCount = [4, 4, 1][index] ?? 0;
      return {
        windowStart: "2026-12-10T00:00:00.000Z",
        agentName: agentNames[definition.id],
        revisionNumber: revision?.revision ?? 1,
        tenantName: tr("城市运营部", "City operations"),
        agentDefinitionId: definition.id,
        agentRevisionId: revision?.id ?? null,
        tenantId: "city-operations",
        origin: "normal",
        currency: "USD",
        runCount,
        succeededCount: runCount - failedCount,
        failedCount,
        resultUnknownCount: 0,
        resolvedCount: runCount,
        successRate: (runCount - failedCount) / runCount,
        failureRate: failedCount / runCount,
        resultUnknownRate: 0,
        feedbackUpCount: 31 - index * 9,
        feedbackDownCount: 2,
        feedbackUpRate: (31 - index * 9) / (33 - index * 9),
        feedbackDownRate: 2 / (33 - index * 9),
        toolFailureRate: 0.021 + index * 0.01,
        latencyP50Ms: 11_400 - index * 2_600,
        latencyP90Ms: 31_800 - index * 6_000,
        latencyP99Ms: 74_200 - index * 9_000,
        averageModelRounds: 4.2 - index,
        toolCalls: runCount * 3,
        failedToolCalls: failedCount * 2,
        inputTokens: runCount * 4_300,
        outputTokens: runCount * 1_200,
        cacheReadTokens: runCount * 2_100,
        cost: Number((runCount * 0.0039).toFixed(2)),
      };
    }),
  };
}

const sandboxProfile = (
  providerKey: "e2b" | "tencent-ags",
  displayName: string,
  endpoint: string,
) => ({
  revision: 1,
  createdAt: "2026-12-02T06:00:00.000Z",
  probeStatus: "healthy",
  browserProbe: { ready: true, memoryMb: 4096 },
  configuration: {
    providerKey,
    displayName,
    endpoint,
    credentialConfigured: true,
    policy: {
      templateId: "office-browser",
      browserTemplateId: "office-browser",
      sessionTtlSeconds: 3600,
      operationTimeoutMs: 60_000,
      lifecycleTimeoutMs: 90_000,
      pausedRetentionSeconds: 86_400,
      idleAction: "pause",
    },
  },
});

export const sandbox = {
  generation: 3,
  routing: {
    mode: "weighted",
    targets: [
      { providerKey: "tencent-ags", profileRevision: 1, weight: 70 },
      { providerKey: "e2b", profileRevision: 1, weight: 30 },
    ],
  },
  profiles: [
    sandboxProfile("tencent-ags", tr("腾讯云 AGS · 上海", "Tencent AGS · Shanghai"), "ap-shanghai"),
    sandboxProfile("e2b", "E2B", "https://api.e2b.app"),
  ],
};

export const tenants = {
  items: [
    {
      tenantId: "city-operations",
      displayName: tr("城市运营部", "City operations"),
      kind: "team",
      isDefault: true,
    },
  ],
};

export const apiKeys = {
  items: [
    {
      id: "key-bi",
      prefix: "hoox_key_7Qm2",
      name: tr("经营看板", "Operations dashboard"),
      note: tr("每周五拉取复盘报告", "Pulls the Friday review"),
      scopes: ["runs:read", "threads:write"],
      createdAt: "2026-12-03T02:00:00.000Z",
      lastUsedAt: date,
    },
    {
      id: "key-ticket",
      prefix: "hoox_key_Lr9x",
      name: tr("客服工单系统", "Support desk"),
      scopes: ["threads:write"],
      createdAt: "2026-11-18T08:30:00.000Z",
      lastUsedAt: "2026-12-10T11:02:00.000Z",
    },
  ],
};

export const webhooks = {
  items: [
    {
      id: "hook-reports",
      name: tr("报告归档", "Report archive"),
      endpointUrl: "https://hooks.rideops.example/reports",
      eventTypes: ["run.succeeded", "artifact.published"],
      createdAt: "2026-12-03T02:10:00.000Z",
    },
  ],
};

export const modelProviders = { items: modelRevisions };

export const webTools = {
  enabled: true,
  searchProvider: "tavily",
  fetchProvider: "tavily",
  defaultResultCount: 5,
  configuredProviders: { deepseek: false, baidu: false, tavily: true },
};
