import { useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import { ExportOutlined } from "@ant-design/icons";
import type {
  AdminAgentDefinitionList,
  AdminControlOverviewDto,
  EvaluationSuiteSummary,
} from "@hoox/protocol";
import { Button, Spin, Tag } from "antd";
import { useEffect, useState } from "react";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { PlatformDate } from "./platform-page.js";
import { USER_APP_FALLBACK_AGENT_ID, type UserAppSettingsDto } from "./user-app-api.js";

const BUILTIN_AGENT_ID = USER_APP_FALLBACK_AGENT_ID;

interface StartPageData {
  readonly attempt: number;
  readonly overview?: AdminControlOverviewDto | undefined;
  readonly agents?: AdminAgentDefinitionList | undefined;
  readonly suites?: readonly EvaluationSuiteSummary[] | undefined;
  readonly userApp?: UserAppSettingsDto | undefined;
}

export function AdminStartPage({
  controlApi,
  agentApi,
  evaluationApi,
  publicationAccess,
  userAppSettings,
  onNavigate,
}: {
  readonly controlApi: AdminControlApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly publicationAccess: boolean;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onNavigate: (path: string) => void;
}) {
  const { t, locale } = useAdminCopy();
  const [data, setData] = useState<StartPageData>();
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setData(undefined);
    const overviewTask =
      typeof controlApi.overview === "function"
        ? controlApi.overview().catch(() => undefined)
        : Promise.resolve(undefined);
    const agentsTask =
      typeof agentApi.listAgentDefinitions === "function"
        ? agentApi.listAgentDefinitions().catch(() => undefined)
        : Promise.resolve(undefined);
    const suitesTask =
      typeof evaluationApi.listSuites === "function"
        ? evaluationApi
            .listSuites({ limit: 50 })
            .then((result) => result.items)
            .catch(() => undefined)
        : Promise.resolve(undefined);
    const userAppTask =
      userAppSettings !== undefined
        ? Promise.resolve(userAppSettings)
        : typeof controlApi.getUserAppSettings === "function"
          ? controlApi.getUserAppSettings().catch(() => undefined)
          : Promise.resolve(undefined);

    void Promise.all([overviewTask, agentsTask, suitesTask, userAppTask]).then(
      ([overview, agents, suites, userApp]) => {
        if (!active) return;
        setData({ attempt: loadAttempt, overview, agents, suites, userApp });
      },
    );
    return () => {
      active = false;
    };
  }, [agentApi, controlApi, evaluationApi, userAppSettings, loadAttempt]);

  if (data?.attempt !== loadAttempt) {
    return (
      <div className="start-page-loading">
        <Spin aria-label={t("loadingStartupList")} />
      </div>
    );
  }

  const overview = data.overview;
  const agentItems = data.agents?.items ?? [];
  const canManageAgents = data.agents?.canManage ?? false;
  const suites = data.suites ?? [];
  const activeUserApp = userAppSettings ?? data.userApp;
  const userAppEnabled = activeUserApp?.enabled ?? true;
  const boundAgentId = activeUserApp?.boundAgentDefinitionId ?? BUILTIN_AGENT_ID;
  const boundAgentItem = agentItems.find((item) => item.definition.id === boundAgentId);
  const boundAgentName =
    activeUserApp?.agent?.displayName ??
    boundAgentItem?.revision?.displayName ??
    (boundAgentId === BUILTIN_AGENT_ID
      ? t("hooxDefaultAssistant")
      : locale === "zh-CN"
        ? boundAgentId
        : t("agentNameUnavailable"));

  const customAgents = agentItems.filter((item) => item.definition.id !== BUILTIN_AGENT_ID);
  const publishedCustomAgents = customAgents.filter(
    (item) => item.definition.status === "published",
  );
  const unpublishedCustomDraft = customAgents.find(
    (item) => item.definition.status === "draft" || item.definition.status !== "published",
  );
  const latestCustomAgent = customAgents[0];
  const latestPublishedCustomAgent = publishedCustomAgents[0];

  const completedSuites = suites.filter((suite) => suite.recentBatch?.status === "completed");

  const step1Done = overview?.activeModel !== undefined;
  const step2Done = customAgents.length > 0;
  // 第三步「验证与评测」为推荐、可跳过：不阻断第四步发布，也不让上线进度卡住。
  const step3Done = completedSuites.length > 0;
  const step4Done = publishedCustomAgents.length > 0;

  const coreDoneCount = [step1Done, step2Done, step4Done].filter(Boolean).length;
  const coreProgressPercent = Math.round((coreDoneCount / 3) * 100);

  const step1State = step1Done ? "is-done" : "is-current";
  const step2State = step2Done ? "is-done" : step1Done ? "is-current" : "is-pending";
  const step3State = step3Done ? "is-done" : "is-recommended";
  const step4State = step4Done ? "is-done" : step1Done && step2Done ? "is-current" : "is-pending";

  const orderedAgents = [
    ...customAgents,
    ...agentItems.filter((item) => item.definition.id === BUILTIN_AGENT_ID),
  ].slice(0, 6);

  const activeModelSummary =
    overview?.activeModel === undefined
      ? t("defaultModelNotConfiguredBackstage")
      : `${overview.activeModel.configuration.displayName} / ${overview.activeModel.configuration.defaultModelId}`;
  const activeMemoryEnabled = overview?.activeMemory?.configuration.enabled === true;
  const stats = overview?.statistics;

  return (
    <div className="admin-page agent-page-wide workspace-page start-page">
      <WorkspacePageHead
        title={t("putYourFirstBusinessOn")}
        description={t("configuresTheModelCreatesThe")}
        actions={
          !step1Done ? (
            <Button type="primary" onClick={() => onNavigate("/models")}>
              {t("goToConfigureModel")}
            </Button>
          ) : !step2Done && canManageAgents ? (
            <Button type="primary" onClick={() => onNavigate("/agent-definitions/draft/new")}>
              {t("newAgent")}
            </Button>
          ) : latestPublishedCustomAgent && userAppEnabled ? null : unpublishedCustomDraft ? (
            <Button
              type="primary"
              onClick={() =>
                onNavigate(
                  `/agent-definitions/${encodeURIComponent(unpublishedCustomDraft.definition.id)}`,
                )
              }
            >
              {t("goToLaunch")}
            </Button>
          ) : (
            <Button type="primary" onClick={() => onNavigate("/user-app")}>
              {t("goToUserSettings")}
            </Button>
          )
        }
      />
      {(data.overview === undefined || data.agents === undefined || data.suites === undefined) && (
        <div className="start-data-error" role="alert">
          <span>{t("partialUplinkStatusIsTemporarily")}</span>
          <Button size="small" onClick={() => setLoadAttempt((count) => count + 1)}>
            {t("reread")}
          </Button>
        </div>
      )}
      <section className="start-card start-steps-card" aria-label={t("startStep")}>
        <div className="start-card-head">
          <h2>{t("checkTheListOnline")}</h2>{" "}
          <div className="start-progress-pill" role="status" aria-label={t("coreOnlineProgress")}>
            <span>
              {t("coreSteps")}
              <strong>{coreDoneCount} / 3</strong>
              {step3Done
                ? t("theRecommendedAssessmentHasBeen")
                : coreDoneCount === 3
                  ? t("onlineEvaluationOptional")
                  : ""}
            </span>
            <div className="start-progress-bar" aria-hidden="true">
              <div
                className="start-progress-bar-fill"
                style={{ width: `${coreProgressPercent}%` }}
              />
            </div>
          </div>
        </div>
        <ol className="start-steps-list">
          <li className={`start-step-row ${step1State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step1Done ? "✓" : "1"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>{t("configureModelServices")}</strong>
                <Tag>{step1Done ? t("ready2") : t("toBeConfigured")}</Tag>
              </div>
              <p className="start-step-desc">{t("accessModelProviderSelectsThe")}</p>
              <div className="start-step-fact">
                <span>{t("currentDefaultModel")}</span>
                <code>{activeModelSummary}</code>
              </div>
            </div>
            <div className="start-step-actions">
              <Button size="small" type="default" onClick={() => onNavigate("/models")}>
                {step1Done ? t("managementModel") : t("goToConfigureModel")}
              </Button>
            </div>
          </li>

          <li className={`start-step-row ${step2State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step2Done ? "✓" : "2"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>{t("newAndConfigureAgent")}</strong>
                <Tag>{step2Done ? t("created", customAgents.length) : t("toBeCreated")}</Tag>
              </div>
              <p className="start-step-desc">{t("setsTheNameInstructionsAnd")}</p>
              <div className="start-step-fact">
                {latestCustomAgent ? (
                  <span>
                    {t("recently")}
                    <strong>
                      {latestCustomAgent.revision?.displayName ??
                        (locale === "zh-CN"
                          ? latestCustomAgent.definition.id
                          : t("agentNameUnavailable"))}
                    </strong>
                    （
                    {latestCustomAgent.revision
                      ? t("agentDefinitionsLabel2", latestCustomAgent.revision.revision)
                      : t("noVersionAvailable2")}
                    ·{" "}
                    {latestCustomAgent.definition.status === "published"
                      ? t("published")
                      : t("draft")}
                    ）
                  </span>
                ) : (
                  <span>{t("noCustomBusinessCreatedAgent")}</span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              {canManageAgents && (
                <Button
                  size="small"
                  type="default"
                  onClick={() => onNavigate("/agent-definitions/draft/new")}
                >
                  {t("newAgent")}
                </Button>
              )}
              {latestCustomAgent && (
                <Button
                  size="small"
                  onClick={() =>
                    onNavigate(
                      `/agent-definitions/${encodeURIComponent(latestCustomAgent.definition.id)}`,
                    )
                  }
                >
                  {t("viewDetails")}
                </Button>
              )}
            </div>
          </li>

          <li className={`start-step-row ${step3State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step3Done ? "✓" : "3"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>{t("certificationAndEvaluation")}</strong>
                <Tag>{t("recommendations2")}</Tag>
                <Tag>{step3Done ? t("authenticationCompleted") : t("skip")}</Tag>
              </div>
              <p className="start-step-desc">{t("tryToTalkAtPlaygroup")}</p>
              <div className="start-step-fact">
                {step3Done ? (
                  <span>
                    {t(
                      "completedRunningValidationOfAssessment",
                      completedSuites.length,
                      suites.length,
                      " ",
                    )}
                  </span>
                ) : suites.length > 0 ? (
                  <span>{t("anEvaluationHasBeenDeveloped", suites.length)}</span>
                ) : (
                  <span>{t("noEvaluationSetCreatedCan")}</span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              <Button size="small" onClick={() => onNavigate("/playground")}>
                {t("tryRunningAtPlaygroup")}
              </Button>
              <Button size="small" onClick={() => onNavigate("/evaluations")}>
                {t("goToEvaluation")}
              </Button>
            </div>
          </li>

          <li className={`start-step-row ${step4State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step4Done ? "✓" : "4"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>{t("publishAndConfigureUserOr")}</strong>
                <Tag>
                  {step4Done ? t("online2", publishedCustomAgents.length) : t("toBePublished")}
                </Tag>
              </div>
              <p className="start-step-desc">{t("theApiCallsAreAvailable")}</p>
              <div className="start-step-fact">
                {userAppEnabled ? (
                  <span>
                    {t("autocurrentUser")}
                    <code>/app</code>
                    {t("currentBinding")}
                    <strong>{boundAgentName}</strong>
                    {latestPublishedCustomAgent
                      ? t(
                          "issued",
                          latestPublishedCustomAgent.revision?.displayName ??
                            latestPublishedCustomAgent.definition.id,
                        )
                      : unpublishedCustomDraft
                        ? t(
                            "draftReady",
                            unpublishedCustomDraft.revision?.displayName ??
                              unpublishedCustomDraft.definition.id,
                          )
                        : ""}
                  </span>
                ) : (
                  <span>
                    {t("autopilotUserClosedAccess")}
                    <code>/app</code>
                    {t("returnsAllReleasedAgentsCan")}
                  </span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              {latestPublishedCustomAgent ? (
                <>
                  {userAppEnabled && (
                    <Button size="small" type="default" href="/app">
                      {t("openUserApp2")}
                      <ExportOutlined />
                    </Button>
                  )}
                  <Button size="small" type="default" onClick={() => onNavigate("/user-app")}>
                    {t("goToUserSettings")}
                  </Button>
                  <Button size="small" onClick={() => onNavigate("/integration-api-keys")}>
                    API Key
                  </Button>
                </>
              ) : unpublishedCustomDraft ? (
                <>
                  <Button
                    size="small"
                    type="default"
                    onClick={() =>
                      onNavigate(
                        `/agent-definitions/${encodeURIComponent(unpublishedCustomDraft.definition.id)}`,
                      )
                    }
                  >
                    {t("goToLaunch")}
                  </Button>
                  <Button size="small" onClick={() => onNavigate("/user-app")}>
                    {t("userSettings")}
                  </Button>
                </>
              ) : (
                <>
                  <Button size="small" onClick={() => onNavigate("/user-app")}>
                    {t("userSettings")}
                  </Button>
                  {userAppEnabled && (
                    <Button size="small" href="/app">
                      {t("openUserApp2")}
                      <ExportOutlined />
                    </Button>
                  )}
                </>
              )}
            </div>
          </li>
        </ol>
      </section>

      <section className="start-lower-grid">
        <div className="start-card">
          <div className="start-card-head">
            <h2>{t("mineAgent")}</h2>
            <div className="start-card-head-actions">
              <Button size="small" type="text" onClick={() => onNavigate("/agent-definitions")}>
                {t("all4")}
              </Button>
              {canManageAgents && (
                <Button size="small" onClick={() => onNavigate("/agent-definitions/draft/new")}>
                  {t("newAgent2")}
                </Button>
              )}
            </div>
          </div>
          {orderedAgents.length === 0 ? (
            <div className="start-empty-box">{t("canNotSeeAgent")}</div>
          ) : (
            <ul className="start-agent-list">
              {orderedAgents.map(({ definition, revision }) => {
                const displayName =
                  revision?.displayName ??
                  (locale === "zh-CN" ? definition.id : t("agentNameUnavailable"));
                const isBuiltin = definition.id === BUILTIN_AGENT_ID;
                const isPublished = definition.status === "published";
                const isBound = definition.id === boundAgentId;
                const isLiveInUserApp = isBound && userAppEnabled && isPublished;
                const avatarChar = Array.from(displayName)[0] ?? "A";
                return (
                  <li key={definition.id} className="start-agent-row">
                    <div className="start-agent-main">
                      <div
                        className={`start-agent-avatar${isBuiltin ? " is-neutral" : ""}`}
                        aria-hidden="true"
                      >
                        {avatarChar}
                      </div>
                      <div className="start-agent-info">
                        <div className="start-agent-name">
                          <strong>{displayName}</strong>
                          <Tag>
                            {isPublished ? t("published") : t("draft")}
                            {revision ? t("version9", revision.revision) : ""}
                          </Tag>
                          {isBuiltin && <Tag>{t("platformInternal")}</Tag>}
                          {isLiveInUserApp && (
                            <span className="admin-pill admin-pill-lime">{t("userUsage")}</span>
                          )}
                          {isBound && !userAppEnabled && isPublished && (
                            <Tag>{t("bindUserOff")}</Tag>
                          )}
                        </div>
                        <div className="start-agent-meta">
                          {isLiveInUserApp
                            ? t("selfPorterAppAndApi")
                            : isPublished
                              ? t("callViaApiKey")
                              : t("youCanBindTheUser")}
                          {t("updatedOn", " ")}
                          <PlatformDate value={definition.updatedAt} />
                        </div>
                      </div>
                    </div>
                    <div className="start-agent-actions">
                      {isLiveInUserApp && (
                        <Button size="small" href="/app">
                          {t("openUserApp2")}
                          <ExportOutlined />
                        </Button>
                      )}
                      <Button
                        size="small"
                        onClick={() =>
                          onNavigate(`/agent-definitions/${encodeURIComponent(definition.id)}`)
                        }
                      >
                        {isPublished ? t("management") : t("open2")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="start-card">
          <div className="start-card-head">
            <h2>{t("basicOperatingEnvironment")}</h2>
            <Button size="small" type="text" onClick={() => onNavigate("/overview")}>
              {t("overviewOfTheCockpit")}
            </Button>
          </div>
          <ul className="start-infra-list">
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/models")}
              >
                <span className="start-infra-label">
                  <strong>{t("defaultModel2")}</strong>
                  <span>{activeModelSummary}</span>
                </span>
                <span className="start-infra-right">
                  <Tag>{step1Done ? t("configured") : t("toBeConfigured")}</Tag>
                  <span aria-hidden="true">→</span>
                </span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/sandboxes")}
              >
                <span className="start-infra-label">
                  <strong>{t("sandboxes")}</strong>
                  <span>
                    {stats
                      ? t("activeInstance", stats.sandboxes.active)
                      : t("viewSandboxProvidersAndRoute")}
                  </span>
                </span>
                <span className="start-infra-right">
                  <span>{t("management2")}</span>
                </span>
              </button>
            </li>
            {publicationAccess && (
              <li>
                <button
                  type="button"
                  className="start-infra-link"
                  onClick={() => onNavigate("/skills")}
                >
                  <span className="start-infra-label">
                    <strong>{t("publishedSkill")}</strong>
                    <span>
                      {stats
                        ? t(
                            "aTotalOfReleasesInstalls",
                            stats.skills.published,
                            stats.skills.installed,
                          )
                        : t("managedEnterpriseHasBeenReleased")}
                    </span>
                  </span>
                  <span className="start-infra-right">
                    <span>{t("management2")}</span>
                  </span>
                </button>
              </li>
            )}
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/memory")}
              >
                <span className="start-infra-label">
                  <strong>{t("memory2")}</strong>
                  <span>
                    {activeMemoryEnabled
                      ? (overview?.activeMemory?.configuration.displayName ??
                        t("enabledLongTermMemory"))
                      : t("notEnabledOpenLongTerm")}
                  </span>
                </span>
                <span className="start-infra-right">
                  <Tag>{activeMemoryEnabled ? t("enabled") : t("disabled")}</Tag>
                  <span aria-hidden="true">→</span>
                </span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/runs")}
              >
                <span className="start-infra-label">
                  <strong>{t("closeHourRun")}</strong>
                  <span>
                    {stats
                      ? t("failedFailed", stats.runs.succeeded24h, stats.runs.failed24h)
                      : t("viewRecentDialogueRunsLog")}
                  </span>
                </span>
                <span className="start-infra-right">
                  <span>{t("lookAtTheRecords")}</span>
                </span>
              </button>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}
