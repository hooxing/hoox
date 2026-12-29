import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AgentRevisionDto,
} from "@hoox/protocol";
import { agentApi, agentId } from "../../landing-preview/admin-data.js";
import { sampleToolOption } from "./http-tools.js";
import { tr } from "../text.js";

export { agentId };
export const owner = tr("周宁", "Zhou Ning");

const primaryList = (await agentApi.listAgentDefinitions()) as AdminAgentDefinitionList;
const primaryHistory = (await agentApi.listAgentRevisions(agentId)) as AdminAgentRevisionHistory;
const primaryRevisions = (await Promise.all(
  primaryHistory.items.map((item) => agentApi.readAgentRevision(agentId, item.id)),
)) as AgentRevisionDto[];
const primaryContent = primaryRevisions[1]!.content;

function extraAgent(options: {
  id: string;
  name: string;
  description: string;
  instructions: string;
  question: string;
  status: "published" | "draft";
  updatedAt: string;
}) {
  const revision = {
    ...primaryRevisions[1]!,
    id: `${options.id}-r1`,
    definitionId: options.id,
    revision: 1,
    status: options.status,
    displayName: options.name,
    versionNotes: tr("首个版本", "First version"),
    createdAt: options.updatedAt,
    content: {
      ...primaryContent,
      displayName: options.name,
      description: options.description,
      welcomeMessage: options.description,
      suggestedQuestions: [options.question],
      operatorInstructions: options.instructions,
      skillVersions: [],
    },
  };
  const definition = {
    id: options.id,
    status: options.status,
    ...(options.status === "published" ? { currentRevisionId: revision.id } : {}),
    generation: 1,
    createdAt: "2026-11-20T02:00:00.000Z",
    updatedAt: options.updatedAt,
  };
  return { definition, revisions: [revision] };
}

const extras = [
  extraAgent({
    id: "fleet-dispatch",
    name: tr("车辆调度助理", "Fleet dispatch assistant"),
    description: tr(
      "按站点缺口生成早晚高峰调运建议。",
      "Suggests rebalancing moves for rush-hour station shortages.",
    ),
    instructions: tr(
      "读取站点库存与历史借还数据，找出可用车辆低于 15% 的站点，按紧急程度给出调运建议。生成工单前先请调度员确认。",
      "Read station inventory and trip history, find stations below 15% availability, and rank rebalancing moves. Ask a dispatcher to confirm before opening work orders.",
    ),
    question: tr("明早哪些地铁口会缺车？", "Which metro exits will run short tomorrow morning?"),
    status: "published",
    updatedAt: "2026-12-08T03:10:00.000Z",
  }),
  extraAgent({
    id: "rider-support",
    name: tr("骑行客服助理", "Rider support assistant"),
    description: tr(
      "处理扣费、还车和押金问题，需要退款时转人工。",
      "Handles charges, returns and deposits, and hands refunds to a person.",
    ),
    instructions: tr(
      "先核对订单与计费规则，再回答用户。涉及退款或事故时整理经过并转交客服主管，不自行承诺赔付。",
      "Check the trip and pricing rules before replying. For refunds or incidents, summarise the case and hand it to a supervisor without promising compensation.",
    ),
    question: tr("为什么这次还车多扣了 5 元？", "Why was I charged an extra fee on return?"),
    status: "draft",
    updatedAt: "2026-12-07T09:30:00.000Z",
  }),
];

const summarize = ({ content: _content, ...revision }: (typeof primaryRevisions)[number]) => ({
  ...revision,
  changedSections: ["instructions"] as const,
});

export const agentList = {
  ...primaryList,
  externalToolOptions: [...primaryList.externalToolOptions, sampleToolOption],
  items: [
    ...primaryList.items,
    ...extras.map(({ definition, revisions }) => ({
      definition,
      revision: summarize(revisions[0]!),
      description: revisions[0]!.content.description,
      pendingDraftRevisionId: definition.status === "draft" ? revisions[0]!.id : null,
      pendingDraftRevision: definition.status === "draft" ? revisions[0]!.revision : null,
    })),
  ],
};

export const agentNames: Readonly<Record<string, string>> = {
  [agentId]: primaryContent.displayName,
  ...Object.fromEntries(
    extras.map(({ definition, revisions }) => [definition.id, revisions[0]!.content.displayName]),
  ),
};

export const currentRevision = primaryRevisions[1]!;

// 线上版本与各版发布原因；草稿留给发布流程。
const publicationReasons: Readonly<Record<number, string>> = {
  3: tr(
    "月度对照图和 Word 交付通过复核",
    "Monthly comparison chart and Word delivery passed review",
  ),
  2: tr("统一同比口径后上线", "Released after unifying the year-over-year method"),
};
const annotatedHistory = {
  ...primaryHistory,
  items: primaryHistory.items.map((item) => {
    const reason = publicationReasons[item.revision];
    return {
      ...item,
      hasEvaluations: item.revision === 4 || item.revision === 3,
      isCurrent: item.id === primaryHistory.definition.currentRevisionId,
      ...(reason
        ? {
            publicationDecision: {
              outcome: "published" as const,
              reason,
              recordedAt: item.createdAt,
            },
          }
        : {}),
    };
  }),
};

export function revisionHistory(definitionId: string) {
  if (definitionId === agentId) return annotatedHistory;
  const extra = extras.find((item) => item.definition.id === definitionId);
  return extra && { definition: extra.definition, items: extra.revisions.map(summarize) };
}

export function revision(definitionId: string, revisionId: string) {
  const revisions =
    definitionId === agentId
      ? primaryRevisions
      : extras.find((item) => item.definition.id === definitionId)?.revisions;
  return revisions?.find((item) => item.id === revisionId);
}
