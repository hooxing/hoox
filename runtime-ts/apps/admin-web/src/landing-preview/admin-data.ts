import { demoText, noWrite } from "@hoox/landing-demo/frame";
import { date, deliver, docxName, docxType, input, summary } from "@hoox/landing-demo/story";
import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AdminControlOverviewDto,
  ModelProviderRevisionDto,
  PiModelCatalogProviderDto,
} from "@hoox/protocol";
import type { AgentDefinitionApiContract } from "../control-api.js";
import type { EvaluationRedesignApiContract } from "../evaluation-redesign-api.js";
import type { ModelConfigWorkspaceProps } from "../model-config-workspace.js";
import type { RunExplorerApiContract } from "../run-explorer-api.js";
import type { UserAppSettingsDto } from "../user-app-api.js";

export const modelName = "DeepSeek V4 Pro";
const deepseek = {
  providerId: "deepseek",
  displayName: "DeepSeek",
  protocol: "openai-completions",
  protocols: ["openai-completions"],
  baseUrl: "https://api.deepseek.com",
  modelCount: 2,
} satisfies PiModelCatalogProviderDto;
const anthropic = {
  providerId: "anthropic",
  displayName: "Anthropic",
  protocol: "anthropic-messages",
  protocols: ["anthropic-messages"],
  baseUrl: "https://api.anthropic.com",
  modelCount: 1,
} satisfies PiModelCatalogProviderDto;
const openRouter = {
  providerId: "openrouter",
  displayName: "OpenRouter",
  protocol: "openai-completions",
  protocols: ["openai-completions"],
  baseUrl: "https://openrouter.ai/api/v1",
  modelCount: 1,
} satisfies PiModelCatalogProviderDto;
export const providers: readonly PiModelCatalogProviderDto[] = [deepseek, anthropic, openRouter];
const baseModel = {
  enabled: true,
  reasoning: true,
  input: ["text" as const],
  contextWindow: 1_000_000,
  maxTokens: 384_000,
};
const model = {
  ...baseModel,
  id: modelName,
  name: modelName,
  pricing: {
    currency: "USD",
    inputPerMillion: 0.435,
    outputPerMillion: 0.87,
    cacheReadPerMillion: 0.003625,
  },
};
const flash = {
  ...baseModel,
  id: "DeepSeek V4 Flash",
  name: "DeepSeek V4 Flash",
  pricing: {
    currency: "USD",
    inputPerMillion: 0.14,
    outputPerMillion: 0.28,
    cacheReadPerMillion: 0.0028,
  },
};
const sonnet = {
  ...baseModel,
  id: "Claude Sonnet 4.6",
  name: "Claude Sonnet 4.6",
  maxTokens: 64_000,
  input: ["text" as const, "image" as const],
};
const gpt = {
  ...baseModel,
  id: "GPT-5",
  name: "GPT-5",
  maxTokens: 128_000,
  contextWindow: 400_000,
};
function provider(
  item: typeof deepseek | typeof anthropic | typeof openRouter,
  revision: number,
  models: ModelProviderRevisionDto["configuration"]["models"],
): ModelProviderRevisionDto {
  return {
    revision,
    versionToken: revision,
    status: "active",
    probeStatus: "healthy",
    createdBy: demoText("周宁"),
    createdAt: date,
    updatedAt: date,
    configuration: {
      providerKey: item.providerId,
      displayName: item.displayName,
      protocol: item.protocol,
      baseUrl: item.baseUrl,
      credentialConfigured: true,
      defaultModelId: models[0]!.id,
      models: [...models],
    },
  };
}
export const modelRevisions = [
  provider(deepseek, 3, [model, flash]),
  provider(anthropic, 2, [sonnet]),
  provider(openRouter, 1, [gpt]),
];
export const overview = {
  generation: 4,
  activeModel: modelRevisions[0],
} as AdminControlOverviewDto;
export const modelApi = {
  findPiModelCatalogModels: async ({ providerId }: { providerId: string }) => {
    const source = modelRevisions.find((entry) => entry.configuration.providerKey === providerId);
    if (!source) return [];
    return source.configuration.models.map((item) => ({
      ...item,
      providerId,
      providerName: source.configuration.displayName,
      api: source.configuration.protocol,
    }));
  },
  discoverModelProviderModels: noWrite,
} satisfies ModelConfigWorkspaceProps["api"];

export const agentId = demoText("运营复盘");
const agentName = demoText("运营复盘助理");
const modelRef = {
  mode: "pinned",
  providerKey: "deepseek",
  providerRevision: 3,
  modelId: model.id,
} as const;
const content = {
  suggestedQuestions: [input],
  displayName: agentName,
  description: demoText("汇总运营数据，生成可在复盘会上使用的图文报告。"),
  welcomeMessage: demoText("把本周要讨论的数据传给我，先从趋势和增长来源看起。"),
  operatorInstructions: demoText(
    "你负责准备周五运营复盘材料。先读取用户上传的共享单车月度数据，核对月份、缺失值与年度总量。\n\n比较 2011–2012 年的租借趋势和同比增长。只有拿到可核对的用户分组汇总时，才计算注册用户对新增租借的贡献。\n\n用中文交付一份 Word 报告，包含摘要、月度趋势图、数据口径和下一步建议。图轴写清单位，并标注数据来源。",
  ),
  model: modelRef,
  tools: {
    mode: "configured",
    builtinTools: ["read", "exec_command", "skill", "deliver_file"],
    externalTools: [],
    clientTools: [],
  },
  skillVersions: [
    { skillId: "ride-metrics", version: "2026.12" },
    { skillId: "word-briefing", version: "2026.12" },
  ],
  includeTenantSkills: false,
  sandboxIdleAction: "pause",
  memory: { mode: "platform_default" },
} as const;
const revisionInfo = [
  {
    revision: 4,
    status: "draft",
    at: "2026-12-10T19:00:00Z",
    notes: demoText("补充用户分组口径与注册用户增长贡献"),
  },
  {
    revision: 3,
    status: "published",
    at: "2026-12-09T07:40:00Z",
    notes: demoText("加入 2011–2012 年按月对照图，支持 Word 交付"),
  },
  {
    revision: 2,
    status: "published",
    at: "2026-12-04T06:20:00Z",
    notes: demoText("统一同比计算、月份校验与图表单位"),
  },
] as const;
const versions = revisionInfo.map(({ revision, status, at, notes }) => ({
  id: demoText("第 {version} 版").replace("{version}", String(revision)),
  definitionId: agentId,
  revision,
  status,
  displayName: agentName,
  versionNotes: notes,
  digest: "0".repeat(64),
  createdAt: at,
  createdBy: "operations",
  createdByDisplayName: demoText("周宁"),
  changedSections: ["instructions", "tools"] as const,
  content:
    revision === 4
      ? content
      : {
          ...content,
          operatorInstructions:
            revision === 3
              ? demoText(
                  "按月对比 2011 年和 2012 年共享单车租借次数，汇总同比增长。\n\n用中文交付带月度趋势图的 Word 报告，列出数据口径和下一步建议。",
                )
              : demoText("核对 CSV 的月份和租借次数，生成运营复盘摘要。"),
        },
}));
const definition = {
  id: agentId,
  status: "published",
  currentRevisionId: versions[1]!.id,
  generation: 4,
  createdAt: "2026-12-02T09:00:00Z",
  updatedAt: date,
} as const;
export const userAppSettings = {
  enabled: true,
  boundAgentDefinitionId: agentId,
  generation: 1,
} satisfies UserAppSettingsDto;

export const playgroundRunApi = {
  listRuns: async () => ({ items: [], contentAccess: true }),
  getRun: noWrite,
  readRunContent: noWrite,
} satisfies RunExplorerApiContract;

const history = {
  definition,
  items: versions.map(({ content: _content, ...item }) => item),
} as unknown as AdminAgentRevisionHistory;
export const agentList = {
  canManage: true,
  defaultHarnessPrompt: demoText("先核对数据来源和口径。生成文件后，以附件交付可下载版本。"),
  builtinToolLimit: ["read", "exec_command", "skill", "deliver_file"],
  pinnedModelOptions: [modelRef],
  externalToolOptions: [],
  skillOptions: [
    {
      skillId: "ride-metrics",
      displayName: demoText("运营数据分析"),
      description: demoText("汇总租借次数，核对同比与用户分组口径。"),
      versions: ["2026.12"],
      versionLabels: [{ version: "2026.12", versionLabel: "v3" }],
    },
    {
      skillId: "word-briefing",
      displayName: demoText("图文 Word 报告"),
      description: demoText("生成趋势图并整理为可交付的 Word 文档。"),
      versions: ["2026.12"],
      versionLabels: [{ version: "2026.12", versionLabel: "v2" }],
    },
  ],
  items: [
    {
      definition,
      revision: history.items[1],
      description: content.description,
      pendingDraftRevisionId: versions[0]!.id,
      pendingDraftRevision: versions[0]!.revision,
    },
  ],
} as unknown as AdminAgentDefinitionList;
export const agentApi = {
  getAgentAccess: async () => ({ canRead: true, canWrite: true, canPublish: true }),
  listAgentDefinitions: async () => agentList,
  listAgentRevisions: async () => history,
  readAgentRevision: async (_id: string, revisionId: string) =>
    versions.find((item) => item.id === revisionId) ?? versions[1],
  createAgentDefinition: noWrite,
  saveAgentRevision: noWrite,
  deactivateAgentDefinition: noWrite,
  revokeAgentRevision: noWrite,
  restoreAgentDefinition: noWrite,
  exportAgentConfiguration: noWrite,
  validateAgentConfiguration: noWrite,
  importAgentConfiguration: noWrite,
} as unknown as AgentDefinitionApiContract;

const suite = {
  suiteId: demoText("运营报告校验"),
  name: demoText("共享单车复盘报告核验"),
  description: demoText("核对年度总量、注册用户贡献和带图 Word 交付。"),
  status: "active",
  contentVersion: 2,
  caseCount: 3,
  usedDefinitionIds: [agentId],
  updatedAt: date,
  contentAccess: true,
  permissions: { canWrite: false, canExport: false, canLaunch: true },
  reviewer: {
    model: { ...modelRef, providerDigest: "0".repeat(64) },
    rubric: demoText("读者是运营团队；数字以提供的 CSV 为准。"),
    includeToolResults: false,
  },
};
const coverage = { state: "complete", samples: 3, population: 3 };
const noCoverage = { state: "missing", samples: 0, population: 3 };
const metrics = {
  runUsage: {
    tokens: { input: 4130, output: 1960, cacheRead: 600 },
    tokenCoverage: coverage,
    costs: [{ currency: "USD", amount: "0.004" }],
    costCoverage: coverage,
  },
  reviewUsage: { tokens: null, tokenCoverage: noCoverage, costs: [], costCoverage: noCoverage },
  averageLatencyMs: 18260,
  latencyCoverage: coverage,
};
const cases = [
  demoText("年度租借量与同比增幅"),
  demoText("注册用户对增量的贡献"),
  demoText("含月度趋势图的 Word 交付"),
];
// 每题的检查项；`current`、`previous` 是两版各自的得分（无得分表示信息不足）和理由。
const checks = [
  [
    {
      assertion: { kind: "text_contains", value: "64.9%", weight: 2, required: true },
      current: [1, demoText("报告已包含该项结果。")],
      previous: [1, demoText("报告已包含该项结果。")],
    },
    {
      assertion: {
        kind: "model_check",
        statement: demoText("写明了两年的租借总量"),
        weight: 1,
        required: false,
      },
      current: [1, demoText("回复列出了两年各自的租借总量。")],
      previous: [1, demoText("回复列出了两年各自的租借总量。")],
    },
  ],
  [
    {
      assertion: {
        kind: "text_contains",
        value: demoText("84 次来自注册用户"),
        weight: 2,
        required: true,
      },
      current: [1, demoText("报告已包含该项结果。")],
      previous: [0, demoText("这一版没有给出注册用户对增量的贡献比例。")],
    },
    {
      assertion: {
        kind: "model_score",
        rubric: demoText("口径说明是否清楚"),
        minimumScore: 0.5,
        weight: 1,
        required: false,
      },
      current: [0.75, demoText("分组口径和计算方式都讲清楚了。")],
      previous: [0.5, demoText("只说了用户增多，没讲按什么口径拆分。")],
    },
    {
      assertion: {
        kind: "model_check",
        statement: demoText("说明了对比覆盖哪几个月"),
        weight: 1,
        required: false,
      },
      current: [1, demoText("回复说明按 1–12 月逐月对比。")],
      previous: [undefined, demoText("回复没有写覆盖哪些月份。")],
    },
  ],
  [
    {
      assertion: {
        kind: "artifact_exists",
        name: docxName,
        type: docxType,
        weight: 2,
        required: true,
      },
      current: [1, demoText("报告已包含该项结果。")],
      previous: [1, demoText("报告已包含该项结果。")],
    },
    {
      assertion: {
        kind: "model_check",
        statement: demoText("趋势图按月标出了两年数据"),
        weight: 1,
        required: false,
      },
      current: [1, demoText("图里按月画出了两年的数据。")],
      previous: [0, demoText("图里只有全年合计，看不到按月走势。")],
    },
  ],
] as const;
const versionKeys = ["current", "previous"] as const;
/** 按检查项算出一题在某一版上的结果，口径与后端约定一致。 */
function caseResult(caseIndex: number, versionIndex: number) {
  const items = checks[caseIndex]!.map((check, assertionIndex) => {
    const [score, reason] = check[versionKeys[versionIndex]!];
    const { weight, required } = check.assertion;
    const minimum = "minimumScore" in check.assertion ? check.assertion.minimumScore : 1;
    const outcome = score === undefined ? "unknown" : score >= minimum ? "passed" : "failed";
    return {
      reason,
      result: {
        assertionIndex,
        outcome,
        ...(score === undefined ? {} : { score }),
        weight,
        required,
      },
    };
  });
  const scored = items.flatMap(({ result }) => ("score" in result ? [result] : []));
  const score =
    scored.reduce((sum, item) => sum + item.score! * item.weight, 0) /
    scored.reduce((sum, item) => sum + item.weight, 0);
  const passed = items.every(({ result }) => !result.required || result.outcome === "passed");
  return { items, score, outcome: passed ? "passed" : "failed" };
}
const batches = versions.slice(0, 2).map((revision, index) => ({
  batchId: demoText("复盘核验 · 第 {version} 版").replace("{version}", String(revision.revision)),
  suiteId: suite.suiteId,
  suiteName: suite.name,
  createdAt: index === 0 ? date : "2026-12-09T08:00:00Z",
  finishedAt: date,
  status: "completed",
  revision: revision.revision,
  target: { definitionId: agentId, revisionId: revision.id, revisionStatus: revision.status },
  suiteVersion: suite.contentVersion,
  passRate: index === 0 ? 1 : 2 / 3,
  averageScore: cases.reduce((sum, _, item) => sum + caseResult(item, index).score, 0) / 3,
  totalCases: 3,
  passedCases: index === 0 ? 3 : 2,
  failedCases: index === 0 ? 0 : 1,
  unknownCases: 0,
  cancelledCases: 0,
  maxConcurrency: 4,
  canCancel: false,
  caseSetDigest: "sample_report_checks_v2",
  metrics,
}));
export const exampleCases = cases.map((name, index) => ({
  caseId: name,
  name,
  imported: false,
  content: {
    inputText: [
      input,
      demoText("今年的增长里，注册用户贡献了多少？"),
      demoText("整理成带月度趋势图的 Word 报告。"),
    ][index]!,
    assertions: checks[index]!.map((check) => check.assertion),
    attachments: [],
  },
}));
export const evaluationApi = {
  listSuites: async () => ({ canCreate: false, items: [suite] }),
  getSuite: async () => suite,
  listBatches: async () => ({ items: batches }),
  listAgentBatches: async () => ({ items: batches }),
  listSuiteAgents: async () => ({
    items: [
      {
        definitionId: agentId,
        displayName: content.displayName,
        batchCount: batches.length,
        latestCompletedBatch: batches[0],
      },
    ],
  }),
  getMatrix: async () => ({
    baselineBatchId: batches[1]!.batchId,
    columns: batches.map((batch, i) => ({
      ...batch,
      comparedCases: i === 0 ? cases.length : null,
      passRateDelta: i === 0 ? 1 / 3 : null,
      averageScoreDelta: i === 0 ? batch.averageScore - batches[1]!.averageScore : null,
      passedToUnknownCases: 0,
      suiteVersionDiffers: false,
      reviewerConfigDiffers: false,
    })),
    rows: cases.map((name, rowIndex) => ({
      caseId: name,
      name,
      imported: false,
      cells: batches.map((batch, i) => ({
        batchId: batch.batchId,
        outcome: caseResult(rowIndex, i).outcome,
        score: caseResult(rowIndex, i).score,
        change: i === 0 && rowIndex === 1 ? "improved" : "unchanged",
        canOpenDetail: true,
      })),
    })),
  }),
  previewBatch: async () => ({
    suiteId: suite.suiteId,
    totalCases: 3,
    totalRuns: 3,
    estimate: metrics,
    missingTools: [],
  }),
  getBatchCase: async (suiteId: string, batchId: string, caseId: string) => {
    const caseIndex = cases.indexOf(caseId);
    const versionIndex = batches.findIndex((batch) => batch.batchId === batchId);
    const { items, score, outcome } = caseResult(caseIndex, versionIndex);
    return {
      contentAccess: true,
      suiteId,
      batchId,
      caseId,
      name: caseId,
      imported: false,
      outcome,
      evidenceStatus: "available",
      metrics,
      score,
      assertions: items.map((item) => item.result),
      content: {
        inputText: input,
        assertions: checks[caseIndex]!.map((check) => check.assertion),
        attachments: [],
        finalReply:
          outcome === "passed"
            ? summary.replaceAll("**", "") + "\n\n" + deliver
            : demoText("2011 年租借 124.3 万次，2012 年 205.0 万次，同比增长 64.9%。") + deliver,
        explanations: items.map(({ result, reason }) => ({
          assertionIndex: result.assertionIndex,
          reason,
        })),
        actualToolCalls: [
          { toolName: "exec_command", status: "succeeded" },
          { toolName: "deliver_file", status: "succeeded" },
        ],
        actualArtifacts: [{ name: docxName, mediaType: docxType }],
      },
    };
  },
  getCaseTrajectory: async () => ({
    contentAccess: true,
    attemptId: demoText("首轮执行"),
    evidenceStatus: "available",
    events: [
      {
        sequence: 1,
        occurredAt: date,
        lane: "run",
        kind: "run.started",
        content: { text: demoText("接收月度 CSV") },
      },
      {
        sequence: 2,
        occurredAt: date,
        lane: "tool",
        kind: "tool.completed",
        content: { text: demoText("绘制月度租借趋势图") },
      },
      {
        sequence: 3,
        occurredAt: date,
        lane: "model",
        kind: "message.completed",
        content: { text: demoText("交付运营复盘报告") },
      },
    ],
  }),
  launchBatches: noWrite,
  publishRevision: noWrite,
  cancelBatch: noWrite,
} as unknown as EvaluationRedesignApiContract;
