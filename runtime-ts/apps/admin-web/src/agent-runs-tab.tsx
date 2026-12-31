import { useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  agentPath,
  agentRunPath,
  readRunsView,
  runBackLabel,
  writeRunsView,
} from "./agent-runs-view.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { AgentRevisionSummaryItem } from "./evaluation-revision-labels.js";
import { useAdminCopy } from "./i18n/copy.js";
import type { IntegrationApi } from "./integration-api.js";
import { AgentRunList } from "./run-explorer.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";
import { writeRunFilterParams } from "./run-explorer-url.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import { AgentScreeningList, RunScreeningDetailPage } from "./run-screening-pages.js";
import { RunTrace } from "./run-trace.js";

export interface AgentRunsTabProps {
  readonly api: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly modelProviderApi?:
    | Partial<Pick<AdminControlApiContract, "listModelProviders">>
    | undefined;
  readonly screeningApi: RunScreeningApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants"> | undefined;
  readonly definitionId: string;
  readonly agentName: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId: string | undefined;
  readonly canPublishSkills: boolean;
}

/** 顶栏「返回」在页签下层页时回到哪里；在列表层时沿用 Agent 页默认的返回。 */
export function useRunsBack():
  | { readonly label: string; readonly onClick: () => void }
  | undefined {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const { state } = useLocation();
  const [search, setSearch] = useSearchParams();
  const view = readRunsView(search);
  if (view.trace) {
    const label = runBackLabel(state);
    return label
      ? { label, onClick: () => navigate(-1) }
      : {
          label: t("runsBackToList"),
          onClick: () =>
            setSearch(writeRunsView(search, { screening: view.screening, batch: view.batch }), {
              replace: true,
            }),
        };
  }
  if (view.screening && view.batch) {
    return {
      label: t("runsBackToScreening"),
      onClick: () => setSearch(writeRunsView(search, { screening: true }), { replace: true }),
    };
  }
  return undefined;
}

/** Agent 页的「运行记录」页签：本 Agent 的运行、运行详情和筛查。 */
export function AgentRunsTab({
  api,
  agentApi,
  modelProviderApi,
  screeningApi,
  evaluationApi,
  tenantApi,
  definitionId,
  agentName,
  revisions,
  onlineRevisionId,
  canPublishSkills,
}: AgentRunsTabProps) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const location = useLocation();
  const [search, setSearch] = useSearchParams();
  const view = readRunsView(search);
  // 搜索原文不进网址，放在这里让它跨过运行详情保留下来。
  const [text, setText] = useState("");

  const openRun = (
    tenantId: string,
    runId: string,
    owner: string | undefined,
    backLabel: string,
  ) => {
    const state = { runBack: backLabel };
    if (owner === definitionId) navigate(agentRunPath(owner, tenantId, runId, search), { state });
    else if (owner) navigate(agentRunPath(owner, tenantId, runId), { state });
    else navigate(`/runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`, { state });
  };
  const links = {
    onOpenSuite: (id: string) => navigate(`/evaluations/${encodeURIComponent(id)}/cases`),
    onOpenSandboxes: () => navigate("/sandboxes"),
    ...(canPublishSkills ? { onOpenSkills: () => navigate("/skills") } : {}),
  };
  const openAgent = (id: string, revisionId?: string) => {
    const query = revisionId ? `?${new URLSearchParams({ tab: "versions", revisionId })}` : "";
    navigate(`${agentPath(id)}${query}`);
  };
  const tenant = tenantApi === undefined ? {} : { tenantApi };

  if (view.trace) {
    return (
      <RunTrace
        key={`${view.trace.tenantId}/${view.trace.runId}`}
        api={api}
        agentApi={agentApi}
        modelProviderApi={modelProviderApi}
        screeningApi={screeningApi}
        evaluationApi={evaluationApi}
        tenantId={view.trace.tenantId}
        runId={view.trace.runId}
        onOpenAgent={openAgent}
        {...links}
      />
    );
  }

  const subtabs = (
    <nav className="runs-subtabs" aria-label={t("runsSubtabs")}>
      {([false, true] as const).map((screening) => (
        <button
          key={String(screening)}
          type="button"
          aria-current={view.screening === screening ? "page" : undefined}
          onClick={() =>
            setSearch(writeRunsView(search, { screening }), {
              replace: true,
              state: location.state,
            })
          }
        >
          {t(screening ? "runsSubtabScreening" : "runsSubtabRecords")}
        </button>
      ))}
    </nav>
  );
  const openGroup = (groupId: string) =>
    setSearch(writeRunsView(search, { screening: true, batch: { groupId } }));
  const openSettings = () => navigate("/run-screening");

  if (view.screening && view.batch) {
    return (
      <RunScreeningDetailPage
        key={view.batch.groupId ?? `${view.batch.tenantId}/${view.batch.batchId}`}
        {...view.batch}
        definitionId={definitionId}
        screeningApi={screeningApi}
        runApi={api}
        agentApi={agentApi}
        evaluationApi={evaluationApi}
        {...tenant}
        onOpenGroup={openGroup}
        onOpenRun={(tenantId, runId, owner) =>
          openRun(tenantId, runId, owner, t("runsBackToScreening"))
        }
        onOpenAgent={(id) => openAgent(id)}
        onOpenSettings={openSettings}
        {...links}
      />
    );
  }

  if (view.screening) {
    return (
      <AgentScreeningList
        screeningApi={screeningApi}
        agentApi={agentApi}
        evaluationApi={evaluationApi}
        {...tenant}
        definitionId={definitionId}
        agentName={agentName}
        revisions={revisions}
        onlineRevisionId={onlineRevisionId}
        subtabs={subtabs}
        onOpenBatch={(tenantId, batchId) =>
          setSearch(writeRunsView(search, { screening: true, batch: { tenantId, batchId } }))
        }
        onOpenGroup={openGroup}
        onOpenRun={(tenantId, runId, owner) =>
          openRun(tenantId, runId, owner, t("runsBackToScreening"))
        }
        onOpenSuite={links.onOpenSuite}
        onOpenSettings={openSettings}
      />
    );
  }

  return (
    <AgentRunList
      api={api}
      agentApi={agentApi}
      screeningApi={screeningApi}
      evaluationApi={evaluationApi}
      {...tenant}
      definitionId={definitionId}
      revisions={revisions}
      onlineRevisionId={onlineRevisionId}
      initialSearch={location.search}
      initialText={text}
      subtabs={subtabs}
      onTextChange={setText}
      onFiltersApplied={(filters, range) =>
        setSearch(new URLSearchParams(writeRunFilterParams(location.search, filters, range)), {
          replace: true,
          state: location.state,
        })
      }
      onOpen={(run) => openRun(run.tenantId, run.runId, definitionId, t("runsBackToList"))}
      onOpenGroup={openGroup}
      onOpenAgent={(id) => openAgent(id)}
      onOpenScreeningSettings={openSettings}
      {...links}
    />
  );
}
