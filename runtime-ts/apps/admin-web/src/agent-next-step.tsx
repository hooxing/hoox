import { CheckOutlined } from "@ant-design/icons";
import type { AdminAgentDefinitionList, AdminControlOverviewDto } from "@hoox/protocol";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Button } from "antd";
import { useId } from "react";
import { Link } from "react-router-dom";
import { adminControlOverviewQueryKey, type AdminControlApiContract } from "./control-api.js";
import { useAdminCopy } from "./i18n/copy.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";
import { USER_APP_FALLBACK_AGENT_ID } from "./user-app-api.js";

export type AgentOnboardingApi = {
  readonly control: Pick<AdminControlApiContract, "overview">;
  readonly runs: Pick<RunExplorerApiContract, "listRuns">;
};

export function useAgentModelReady(
  api: AgentOnboardingApi | undefined,
  agents: AdminAgentDefinitionList | undefined,
) {
  const overview = useQuery({
    queryKey: adminControlOverviewQueryKey,
    queryFn: api === undefined ? skipToken : () => api.control.overview(),
    enabled: agents?.canManage === true,
    retry: false,
  });
  if (api === undefined || agents === undefined) return undefined;
  if (agents.pinnedModelOptions.length > 0) return true;
  if (overview.isError || overview.data === undefined) return undefined;
  return hasDefaultModel(overview.data);
}

function hasDefaultModel(overview: AdminControlOverviewDto) {
  const config = overview.activeModel?.configuration;
  if (config !== undefined) {
    return (
      config.credentialConfigured &&
      config.models.some((model) => model.enabled && model.id === config.defaultModelId)
    );
  }
  return overview.deploymentSettings?.some(
    (setting) => setting.key === "MODEL_API_KEY" && setting.configured,
  );
}

export function AgentNextStep({
  agents,
  modelReady,
  api,
  writeLocked,
  onCreate,
  onPublish,
}: {
  readonly agents: AdminAgentDefinitionList["items"];
  readonly modelReady: boolean;
  readonly api: AgentOnboardingApi;
  readonly writeLocked: boolean;
  readonly onCreate: () => void;
  readonly onPublish: (definitionId: string) => void;
}) {
  const { t } = useAdminCopy();
  const titleId = useId();
  const custom = agents.filter(({ definition }) => definition.id !== USER_APP_FALLBACK_AGENT_ID);
  const published = custom.some(({ definition }) => definition.status === "published");
  const draft = custom.find(({ definition }) => definition.status === "draft");
  const target = draft?.definition.id;
  const validation = useQuery({
    queryKey: ["agent-onboarding-validation", target],
    queryFn:
      target === undefined
        ? skipToken
        : async () => {
            const runs = await Promise.allSettled(
              (["playground", "evaluation"] as const).map((origin) =>
                api.runs.listRuns({
                  agentDefinitionId: target,
                  origin,
                  status: "succeeded",
                  limit: 1,
                }),
              ),
            );
            return runs.some((run) => run.status === "fulfilled" && run.value.items.length > 0);
          },
    enabled: modelReady && !published,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  // 已发布的自建 Agent 可通过 API 交付，试跑或评测为可选步骤。
  if (modelReady && published) return null;

  const current = !modelReady ? 0 : target === undefined ? 1 : 3;
  const done = [modelReady, target !== undefined || published, validation.data === true, published];
  const labels = [
    t("nextStepModelLabel"),
    t("newAgent"),
    t("nextStepTestLabel"),
    t("nextStepPublishLabel"),
  ];
  return (
    <section className="agent-next-step" aria-labelledby={titleId}>
      <div className="agent-next-step-heading">
        <div>
          <span id={titleId}>{t("nextStep")}</span>
          <h2>
            {!modelReady
              ? t("nextStepModel")
              : target === undefined
                ? t("nextStepCreate")
                : t("nextStepPublish", draft?.revision?.displayName ?? t("agentNameUnavailable"))}
          </h2>
          {!modelReady && <p>{t("step1Hint")}</p>}
        </div>
        {!modelReady ? (
          <Link className="agent-next-step-action" to="/models">
            {t("configureModel")}
          </Link>
        ) : (
          <Button
            type="primary"
            disabled={writeLocked}
            onClick={() => (target === undefined ? onCreate() : onPublish(target))}
          >
            {t(target === undefined ? "newAgent" : "goToPublishing")}
          </Button>
        )}
      </div>
      <div className="agent-next-step-progress">
        <ol>
          {labels.map((label, index) => (
            <li key={label} aria-current={index === current ? "step" : undefined}>
              <span className={done[index] ? "is-done" : undefined}>
                {done[index] ? <CheckOutlined aria-label={t("ready")} /> : index + 1}
              </span>
              {index === 2 && target !== undefined && modelReady && !done[index] ? (
                <Link to={`/agent-definitions/${encodeURIComponent(target)}?tab=verify`}>
                  {label} · {t("optional")}
                </Link>
              ) : (
                label
              )}
            </li>
          ))}
        </ol>
        <small>{t("nextStepProgress", done.filter(Boolean).length)}</small>
      </div>
    </section>
  );
}
