import type { AgentDefinitionApiContract } from "./control-api.js";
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
  viewingRevisionId,
  view,
  onView,
  onOpenSuite,
  onOpenAgent,
  onPublish,
  onOpenRun,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
  readonly definitionId: string;
  readonly agentName: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId: string | undefined;
  /** 发起评测时默认选它。 */
  readonly viewingRevisionId: string | undefined;
  readonly view: EvaluationView;
  readonly onView: (view: EvaluationView, options?: { readonly replace?: boolean }) => void;
  readonly onOpenSuite: (suiteId: string) => void;
  readonly onOpenAgent: (definitionId: string, view: EvaluationView) => void;
  readonly onPublish?: ((revisionId: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const filters = {
    ...(view.suiteId ? { suiteId: view.suiteId } : {}),
    ...(view.revisionId ? { revisionId: view.revisionId } : {}),
  };
  if (view.launch) {
    return (
      <EvaluationLaunchPage
        api={api}
        agents={agents}
        {...(view.suiteId ? { initialSuiteId: view.suiteId } : {})}
        initialTarget={{
          definitionId,
          ...(viewingRevisionId ? { revisionId: viewingRevisionId } : {}),
        }}
        onBack={() => onView(filters)}
        onLaunched={(suiteId, batchIds) =>
          onView({ suiteId, highlight: batchIds }, { replace: true })
        }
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
        onOpenAgent={() => onView({})}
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
      suiteId={view.suiteId}
      revisionId={view.revisionId}
      highlight={view.highlight ?? []}
      onFilter={(filter) => onView(filter, { replace: true })}
      onOpen={(batch) => onView({ ...filters, suiteId: batch.suiteId, run: batch.batchId })}
      onCompare={(base, other) =>
        onView({ suiteId: base.suiteId, compare: [base.batchId, other.batchId] })
      }
      onLaunch={() => onView({ ...filters, launch: true })}
    />
  );
}
