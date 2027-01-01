import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import { AgentEvaluationHistory } from "./evaluation-agent-history.js";
import { EvaluationComparePage } from "./evaluation-compare-page.js";
import { EvaluationLaunchPage } from "./evaluation-launch-page.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { AgentRevisionSummaryItem } from "./evaluation-revision-labels.js";
import { EvaluationRunPage } from "./evaluation-run-page.js";

/** 「评测」页签里当前看什么；全部来自网址，返回和刷新都停在原处。 */
export interface EvaluationView {
  readonly suiteId?: string | undefined;
  readonly revisionId?: string | undefined;
  /** 一次评测。需同时带 `suiteId`。 */
  readonly run?: string | undefined;
  readonly caseId?: string | undefined;
  /** 对比页抽屉看的是哪一边的批次。 */
  readonly caseBatch?: string | undefined;
  /** 对比的两个批次，基线在前。需同时带 `suiteId`。 */
  readonly compare?: readonly [string, string] | undefined;
  readonly launch?: boolean | undefined;
  readonly highlight?: readonly string[] | undefined;
  /** 历史记录是否展开；进入详情或对比后通过 `list` 保留。 */
  readonly historyOpen?: boolean | undefined;
  /** 进子页面前记录列表的筛选与展开态，返回时恢复。 */
  readonly list?:
    | {
        readonly suiteId?: string | undefined;
        readonly revisionId?: string | undefined;
        readonly historyOpen?: boolean | undefined;
      }
    | undefined;
}

const params = {
  suiteId: "suite",
  revisionId: "version",
  run: "run",
  caseId: "case",
  caseBatch: "of",
} as const;

export function readEvaluationView(search: URLSearchParams): EvaluationView {
  const [base, other] = search.get("compare")?.split(",") ?? [];
  const highlight = search.get("highlight")?.split(",").filter(Boolean);
  return {
    ...Object.fromEntries(
      Object.entries(params).flatMap(([key, name]) => {
        const value = search.get(name);
        return value ? [[key, value]] : [];
      }),
    ),
    ...(base && other ? { compare: [base, other] as const } : {}),
    ...(search.get("launch") ? { launch: true } : {}),
    ...(highlight?.length ? { highlight } : {}),
    ...(search.get("history") ? { historyOpen: true } : {}),
    ...(search.has("listSuite") || search.has("listVersion") || search.has("listHistory")
      ? {
          list: {
            suiteId: search.get("listSuite") ?? undefined,
            revisionId: search.get("listVersion") ?? undefined,
            ...(search.get("listHistory") ? { historyOpen: true } : {}),
          },
        }
      : {}),
  };
}

export function writeEvaluationView(view: EvaluationView): URLSearchParams {
  const search = new URLSearchParams({ tab: "verify" });
  for (const [key, name] of Object.entries(params)) {
    const value = view[key as keyof typeof params];
    if (value) search.set(name, value);
  }
  if (view.compare) search.set("compare", view.compare.join(","));
  if (view.launch) search.set("launch", "1");
  if (view.highlight?.length) search.set("highlight", view.highlight.join(","));
  if (view.historyOpen) search.set("history", "1");
  if (view.list?.suiteId) search.set("listSuite", view.list.suiteId);
  if (view.list?.revisionId) search.set("listVersion", view.list.revisionId);
  if (view.list?.historyOpen) search.set("listHistory", "1");
  return search;
}

export const isEvaluationSubview = (view: EvaluationView): boolean =>
  view.run !== undefined || view.compare !== undefined || view.launch === true;

export function AgentEvaluationTab({
  api,
  agents,
  definitionId,
  agentName,
  revisions,
  onlineRevisionId,
  draftRevisionId,
  viewingRevisionId,
  view,
  onView: navigateView,
  onOpenSuite,
  onOpenSuiteRecords,
  onOpenAgent,
  onPublish,
  onOpenRun,
  modelProviderApi,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
  readonly definitionId: string;
  readonly agentName: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId: string | undefined;
  readonly draftRevisionId: string | undefined;
  /** 发起评测时默认选它。 */
  readonly viewingRevisionId: string | undefined;
  readonly view: EvaluationView;
  readonly onView: (view: EvaluationView, options?: { readonly replace?: boolean }) => void;
  readonly onOpenSuite: (suiteId: string, caseId?: string) => void;
  /** 发起后落到评测集记录，替换掉发起页。 */
  readonly onOpenSuiteRecords: (suiteId: string) => void;
  readonly onOpenAgent: (definitionId: string, view: EvaluationView) => void;
  readonly onPublish?: ((revisionId: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
  readonly modelProviderApi?:
    | Partial<Pick<AdminControlApiContract, "listModelProviders">>
    | undefined;
}) {
  const filters = {
    ...(view.suiteId ? { suiteId: view.suiteId } : {}),
    ...(view.revisionId ? { revisionId: view.revisionId } : {}),
    ...(view.historyOpen ? { historyOpen: true } : {}),
  };
  const onView = (next: EvaluationView, options?: { readonly replace?: boolean }) =>
    navigateView(
      isEvaluationSubview(next)
        ? { ...next, list: isEvaluationSubview(view) ? view.list : filters }
        : next,
      options,
    );
  if (view.launch) {
    // 从结果页「再测一次」进来时带着那次的版本。
    const launchRevisionId = view.revisionId ?? viewingRevisionId;
    return (
      <EvaluationLaunchPage
        api={api}
        agents={agents}
        modelProviderApi={modelProviderApi}
        {...(view.suiteId ? { initialSuiteId: view.suiteId } : {})}
        initialTarget={{
          definitionId,
          ...(launchRevisionId ? { revisionId: launchRevisionId } : {}),
        }}
        onBack={() => onView(filters)}
        onLaunched={(suiteId, batchIds, definitionIds) => {
          const [only, ...others] = definitionIds;
          const landing = { suiteId, highlight: batchIds };
          if (others.length > 0) onOpenSuiteRecords(suiteId);
          else if (only !== undefined && only !== definitionId) onOpenAgent(only, landing);
          else onView(landing, { replace: true });
        }}
        onOpenSuite={onOpenSuite}
      />
    );
  }
  if (view.suiteId && view.compare) {
    const { suiteId, compare } = view;
    return (
      <EvaluationComparePage
        api={api}
        suiteId={suiteId}
        batchIds={compare}
        onlineRevisionId={onlineRevisionId}
        onSwap={() => onView({ suiteId, compare: [compare[1], compare[0]] }, { replace: true })}
        onOpenBatch={(owner, run) => {
          if (owner === definitionId) onView({ suiteId, run });
          else onOpenAgent(owner, { suiteId, run });
        }}
        onOpenSuite={onOpenSuite}
        onOpenRun={onOpenRun}
        openCase={
          view.caseId && view.caseBatch
            ? { batchId: view.caseBatch, caseId: view.caseId }
            : undefined
        }
        onOpenCase={(next) =>
          onView(
            { suiteId, compare, caseId: next?.caseId, caseBatch: next?.batchId },
            { replace: true },
          )
        }
      />
    );
  }
  if (view.suiteId && view.run) {
    const { suiteId, run } = view;
    return (
      <EvaluationRunPage
        api={api}
        definitionId={definitionId}
        agentName={agentName}
        onlineRevisionId={onlineRevisionId}
        revisions={revisions}
        suiteId={suiteId}
        batchId={run}
        caseId={view.caseId}
        onCase={(caseId) => onView({ suiteId, run, caseId }, { replace: true })}
        onOpenBatch={(next) => onView({ suiteId, run: next }, { replace: true })}
        onOpenSuite={onOpenSuite}
        onRelaunch={(revisionId) => onView({ suiteId, revisionId, launch: true })}
        onCompare={(base) => onView({ suiteId, compare: [base, run] })}
        onPublish={onPublish}
        onOpenRun={onOpenRun}
      />
    );
  }
  return (
    <AgentEvaluationHistory
      api={api}
      definitionId={definitionId}
      revisions={revisions}
      onlineRevisionId={onlineRevisionId}
      draftRevisionId={draftRevisionId}
      suiteId={view.suiteId}
      revisionId={view.revisionId}
      historyOpen={view.historyOpen === true}
      highlight={view.highlight ?? []}
      onFilter={(filter) =>
        onView(
          {
            ...(filter.suiteId ? { suiteId: filter.suiteId } : {}),
            ...(filter.revisionId ? { revisionId: filter.revisionId } : {}),
            ...(filter.historyOpen || view.historyOpen ? { historyOpen: true } : {}),
          },
          { replace: true },
        )
      }
      onHistoryOpenChange={(open) =>
        onView(
          {
            ...(view.suiteId ? { suiteId: view.suiteId } : {}),
            ...(view.revisionId ? { revisionId: view.revisionId } : {}),
            ...(open ? { historyOpen: true } : {}),
          },
          { replace: true },
        )
      }
      onOpen={(batch) => onView({ ...filters, suiteId: batch.suiteId, run: batch.batchId })}
      onCompare={(base, other) =>
        onView({ suiteId: base.suiteId, compare: [base.batchId, other.batchId] })
      }
      onLaunch={() => onView({ ...filters, launch: true })}
    />
  );
}
