import { adminNotice, useAdminNotice, errorNotice } from "./i18n/notice.js";
import { displayError } from "./admin-error-message.js";
import { zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import type { EvaluationReviewerModelOption, EvaluationSuiteDetail } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Space, Spin, Tabs, Tooltip } from "antd";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EvaluationCasesPanel } from "./evaluation-cases-panel.js";
import { EvaluationMatrixPanel } from "./evaluation-matrix-panel.js";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  isAuthDenied,
  isContentVersionConflict,
  reviewerModelKey,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import {
  RevisionLabel,
  lookupRevisionLabel,
  useAgentRevisionLabelMap,
} from "./evaluation-revision-labels.js";
import type { EvaluationAgentContext } from "./evaluation-suites-page.js";

export interface EvaluationSuiteDetailPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly suiteId: string;
  /** 打开评测集默认落在结果矩阵（"runs"）。 */
  readonly defaultTab?: "runs" | "cases";
  readonly initialBatchIds?: readonly string[];
  readonly contextAgent?: EvaluationAgentContext | undefined;
  readonly contentAccess?: boolean;
  readonly onBack: () => void;
  readonly onOpenLaunch: (suiteId: string) => void;
  readonly onOpenAgent?: (definitionId: string) => void;
  readonly onOpenRun?: (tenantId: string, runId: string) => void;
  readonly onTabChange?: (tab: "runs" | "cases") => void;
}

export function EvaluationSuiteDetailPage(props: EvaluationSuiteDetailPageProps) {
  const { session, sessionToken } = useEvaluationSessionIdentity(props.api, props.contentAccess);
  return (
    <SessionSuiteDetail
      key={`${session}:${props.suiteId}`}
      session={session}
      sessionToken={sessionToken}
      {...props}
    />
  );
}

function SessionSuiteDetail({
  api,
  agents,
  suiteId,
  defaultTab = "runs",
  initialBatchIds,
  contextAgent,
  contentAccess: forcedContentAccess,
  session,
  sessionToken,
  onBack,
  onOpenLaunch,
  onOpenAgent,
  onOpenRun,
  onTabChange,
}: EvaluationSuiteDetailPageProps & {
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const purge = usePurgeEvaluationSession(session);
  const [activeTab, setActiveTab] = useState<"runs" | "cases">(defaultTab);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [metaNotice, setMetaNotice] = useAdminNotice();
  const previousContentAccess = useRef<boolean | undefined>(undefined);

  const definitionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "agents"),
    queryFn: () => agents.listAgentDefinitions(),
    staleTime: 30_000,
    enabled: !accessRevoked,
  });

  const suiteQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "suite", suiteId),
    queryFn: () => api.getSuite(suiteId),
    enabled: !accessRevoked,
  });

  const reviewerModelsQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "reviewer-models", suiteId),
    queryFn: () => api.listReviewerModels(),
    enabled: !accessRevoked,
  });

  const suiteConfirmed = suiteQuery.isSuccess && suiteQuery.isFetchedAfterMount;
  const modelsConfirmed = reviewerModelsQuery.isSuccess && reviewerModelsQuery.isFetchedAfterMount;
  const confirmed = suiteConfirmed && modelsConfirmed;
  const effectiveContentAccess =
    confirmed &&
    forcedContentAccess !== false &&
    suiteQuery.data.contentAccess &&
    reviewerModelsQuery.data.contentAccess;

  const accessMismatch =
    confirmed &&
    (suiteQuery.data.contentAccess !== reviewerModelsQuery.data.contentAccess ||
      (previousContentAccess.current === true && !effectiveContentAccess));

  const rejected =
    isAuthDenied(definitionsQuery.error) ||
    isAuthDenied(suiteQuery.error) ||
    isAuthDenied(reviewerModelsQuery.error) ||
    accessMismatch;

  const revokeSession = useCallback(() => {
    setAccessRevoked(true);
    setEditMetaOpen(false);
    previousContentAccess.current = undefined;
    purge();
  }, [purge]);

  useLayoutEffect(() => {
    if (rejected || accessRevoked) {
      if (!accessRevoked) setAccessRevoked(true);
      setEditMetaOpen(false);
      previousContentAccess.current = undefined;
      purge();
    } else if (confirmed) {
      previousContentAccess.current = effectiveContentAccess;
    }
  }, [rejected, accessRevoked, confirmed, effectiveContentAccess, purge]);

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of definitionsQuery.data?.items ?? []) {
      map.set(
        item.definition.id,
        item.revision?.displayName ?? (t === zh ? item.definition.id : t("agentNameUnavailable")),
      );
    }
    return map;
  }, [definitionsQuery.data, t]);

  const contextRevisionMap = useAgentRevisionLabelMap({
    agents,
    session,
    definitionIds: contextAgent?.revisionId ? [contextAgent.definitionId] : [],
  });

  if (accessRevoked || rejected) {
    return (
      <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
        <WorkspacePageHead
          title={t("suiteDetails")}
          description={t("suiteDetailSubtitle")}
          parent={{ label: t("evaluationSuites"), onBack }}
        />
        <Alert
          type="error"
          showIcon
          title={t("sessionExpiredSignInRefresh2")}
          description={t("localCacheCleared")}
        />
      </div>
    );
  }

  if (suiteQuery.isError) {
    return (
      <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
        <WorkspacePageHead
          title={t("suiteDetails")}
          description={t("suiteDetailSubtitle")}
          parent={{ label: t("evaluationSuites"), onBack }}
        />
        <Alert
          type="error"
          showIcon
          title={displayError(suiteQuery.error, t)}
          action={<Button onClick={() => void suiteQuery.refetch()}>{t("retry")}</Button>}
        />
      </div>
    );
  }

  if (!confirmed) {
    return (
      <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
        <div className="eval-redesign-state">
          <Spin aria-label={t("confirmingSuitePermissions")} />
        </div>
      </div>
    );
  }

  const suite = suiteQuery.data;
  const reviewerModels = reviewerModelsQuery.data.contentAccess
    ? reviewerModelsQuery.data.models
    : [];
  const sharedAgentIds = suite.usedDefinitionIds;
  const contextAgentName = contextAgent
    ? (agentNameById.get(contextAgent.definitionId) ?? contextAgent.definitionId)
    : undefined;
  const contextRevisionInfo = contextAgent?.revisionId
    ? lookupRevisionLabel(contextRevisionMap, contextAgent.definitionId, contextAgent.revisionId)
    : undefined;

  const headerMetaParts: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (suite.description) {
    headerMetaParts.push({ key: "desc", node: suite.description });
  }
  if (suite.status === "archived") {
    headerMetaParts.push({ key: "status", node: t("archived") });
  }
  if (suite.contentAccess && suite.reviewer) {
    headerMetaParts.push({
      key: "judge",
      node: (
        <>
          {t("judgeModelColon")}
          <span title={t("gradingCriteria", suite.reviewer.rubric)}>
            {t(
              "modelVersionLabel",
              suite.reviewer.model.providerKey,
              suite.reviewer.model.modelId,
              " ",
              suite.reviewer.model.providerRevision,
            )}
          </span>
        </>
      ),
    });
  }
  if (sharedAgentIds.length > 0) {
    headerMetaParts.push({
      key: "agents",
      node: (
        <>
          {t("usedByAgentsPrefix", sharedAgentIds.length)}
          {sharedAgentIds.map((id, index) => (
            <span key={id}>
              {index > 0 && "、"}
              {onOpenAgent ? (
                <button type="button" className="text-button" onClick={() => onOpenAgent(id)}>
                  {agentNameById.get(id) ?? id}
                </button>
              ) : (
                (agentNameById.get(id) ?? id)
              )}
            </span>
          ))}
        </>
      ),
    });
  }

  return (
    <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
      <WorkspacePageHead
        title={suite.name}
        parent={{ label: t("evaluationSuites"), onBack }}
        description={
          headerMetaParts.length > 0 ? (
            <>
              {headerMetaParts.map((part, index) => (
                <Fragment key={part.key}>
                  {index > 0 && " · "}
                  {part.node}
                </Fragment>
              ))}
            </>
          ) : undefined
        }
        actions={
          <Space wrap>
            {!suite.contentAccess && (
              <Tooltip title={t("redactedViewNote")}>
                <Button>{t("redactedReadOnlyView")}</Button>
              </Tooltip>
            )}
            {suite.permissions.canWrite && suite.status === "active" && (
              <Button onClick={() => setEditMetaOpen(true)}>{t("editEvaluationSuite")}</Button>
            )}
            {suite.permissions.canLaunch && suite.status === "active" && (
              <Button
                type="primary"
                disabled={suite.caseCount === 0}
                title={suite.caseCount === 0 ? t("addCaseBeforeRun") : undefined}
                onClick={() => onOpenLaunch(suite.suiteId)}
              >
                {t("startRun")}
              </Button>
            )}
          </Space>
        }
      />
      {contextAgent && (
        <section className="eval-context-strip" aria-label={t("sourceAgentContext")}>
          <div className="eval-context-strip-copy">
            <span>{t("sourceAgentColon")}</span>
            <strong>{contextAgentName}</strong>
            {contextAgent.revisionId && (
              <RevisionLabel
                revisionId={contextAgent.revisionId}
                info={contextRevisionInfo}
                showCopy={false}
              />
            )}
          </div>
          {onOpenAgent && (
            <Button size="small" onClick={() => onOpenAgent(contextAgent.definitionId)}>
              {t("backToPublishArrow", contextAgentName)}
            </Button>
          )}
        </section>
      )}

      {metaNotice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setMetaNotice(undefined)}
          title={metaNotice}
        />
      )}

      <Tabs
        activeKey={activeTab}
        onChange={(key) => {
          const next = key === "cases" ? "cases" : "runs";
          setActiveTab(next);
          onTabChange?.(next);
        }}
        items={[
          {
            key: "runs",
            label: t("resultsMatrixTitle"),
            children: (
              <EvaluationMatrixPanel
                api={api}
                agents={agents}
                session={session}
                sessionToken={sessionToken}
                suite={suite}
                hadContentAccess={effectiveContentAccess || previousContentAccess.current === true}
                agentNameById={agentNameById}
                {...(initialBatchIds === undefined ? {} : { initialBatchIds })}
                onAccessRevoked={revokeSession}
                onOpenLaunch={() => onOpenLaunch(suite.suiteId)}
                {...(onOpenAgent ? { onOpenAgent } : {})}
                {...(onOpenRun ? { onOpenRun } : {})}
              />
            ),
          },
          {
            key: "cases",
            label: t("casesTabCount", suite.caseCount),
            children: (
              <EvaluationCasesPanel
                api={api}
                session={session}
                sessionToken={sessionToken}
                suite={suite}
                hadContentAccess={effectiveContentAccess || previousContentAccess.current === true}
                onAccessRevoked={revokeSession}
                onSuiteMutated={async () => {
                  await queryClient.invalidateQueries({
                    queryKey: evaluationRedesignKey(session, "suite", suiteId),
                  });
                }}
                onOpenRun={onOpenRun}
              />
            ),
          },
        ]}
      />

      {editMetaOpen && suite.contentAccess && (
        <EditSuiteMetaModal
          api={api}
          session={session}
          suite={suite}
          models={reviewerModels}
          onClose={() => setEditMetaOpen(false)}
          onAccessRevoked={revokeSession}
          onUpdated={async (updated) => {
            setEditMetaOpen(false);
            setMetaNotice(adminNotice("suiteMetadataUpdated", updated.contentVersion));
            await queryClient.invalidateQueries({
              queryKey: evaluationRedesignKey(session, "suite", suiteId),
            });
          }}
        />
      )}
    </div>
  );
}

function EditSuiteMetaModal({
  api,
  session,
  suite,
  models,
  onClose,
  onAccessRevoked,
  onUpdated,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly suite: Extract<EvaluationSuiteDetail, { readonly contentAccess: true }>;
  readonly models: readonly EvaluationReviewerModelOption[];
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onUpdated: (updated: EvaluationSuiteDetail) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const [name, setName] = useState(suite.name);
  const [description, setDescription] = useState(suite.description);
  const initialModelKey = suite.reviewer ? reviewerModelKey(suite.reviewer.model) : undefined;
  const [selectedModelKey, setSelectedModelKey] = useState<string | undefined>(initialModelKey);
  const [rubric, setRubric] = useState(suite.reviewer?.rubric ?? "");
  const [expectedVersion, setExpectedVersion] = useState(suite.contentVersion);
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [error, setError] = useAdminNotice();

  const modelOptions = useMemo(() => {
    const entries = models.map((item) => ({
      key: reviewerModelKey(item),
      model: item as Extract<
        EvaluationSuiteDetail,
        { readonly contentAccess: true }
      >["reviewer"] extends { readonly model: infer M } | null
        ? M
        : never,
      label: `${item.providerKey} · ${item.modelId} (rev ${item.providerRevision})`,
    }));
    if (
      suite.reviewer &&
      initialModelKey !== undefined &&
      !entries.some((entry) => entry.key === initialModelKey)
    ) {
      entries.unshift({
        key: initialModelKey,
        model: suite.reviewer.model,
        label: t(
          "modelOptionConfigured",
          suite.reviewer.model.providerKey,
          suite.reviewer.model.modelId,
          suite.reviewer.model.providerRevision,
        ),
      });
    }
    return entries;
  }, [models, suite.reviewer, initialModelKey, t]);

  const updateMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "update-suite-meta", suite.suiteId),
    mutationFn: () => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error(t("suiteNameRequired"));
      const matchedModel = modelOptions.find((item) => item.key === selectedModelKey)?.model;
      if (matchedModel && rubric.trim().length === 0) {
        throw new Error(t("criteriaRequiredWithJudge"));
      }
      return api.updateSuite(suite.suiteId, {
        expectedContentVersion: expectedVersion,
        changes: {
          name: trimmedName,
          description: description.trim(),
          reviewer: matchedModel ? { model: matchedModel, rubric: rubric.trim() } : null,
        },
      });
    },
    onSuccess: async (updated) => {
      await onUpdated(updated);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      if (isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
        setError(errorNotice(caught));
        return;
      }
      setError(errorNotice(caught, adminNotice("suiteUpdateError")));
    },
  });

  return (
    <Modal
      open
      title={t("editSuiteAndJudgeConfig")}
      okText={t("saveUpdate")}
      cancelText={t("cancel")}
      confirmLoading={updateMutation.isPending}
      onCancel={() => {
        if (!updateMutation.isPending) onClose();
      }}
      onOk={() => {
        setError(undefined);
        updateMutation.mutate();
      }}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={12}>
        <div className="eval-field">
          <span>{t("suiteName")}</span>
          <Input
            aria-label={t("editSuiteName")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>{t("purposeDescription")}</span>
          <Input.TextArea
            aria-label={t("editSuiteDescription")}
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>{t("defaultJudgeModel")}</span>
          <Select
            aria-label={t("editJudgeModel")}
            allowClear
            placeholder={t("noJudgeModel")}
            value={selectedModelKey}
            onChange={setSelectedModelKey}
            options={modelOptions.map((item) => ({
              value: item.key,
              label: item.label,
            }))}
          />
        </div>
        {selectedModelKey && (
          <div className="eval-field">
            <span>{t("generalGradingCriteria")}</span>
            <Input.TextArea
              aria-label={t("editGradingCriteria")}
              rows={3}
              value={rubric}
              onChange={(event) => setRubric(event.target.value)}
            />
          </div>
        )}
        {conflictVersion !== undefined && (
          <Alert
            type="warning"
            showIcon
            title={t("versionConflictServerAt")}
            action={
              <Button
                size="small"
                onClick={async () => {
                  const latest = await api.getSuite(suite.suiteId);
                  setExpectedVersion(latest.contentVersion);
                  setConflictVersion(undefined);
                  setError(undefined);
                }}
              >
                {t("syncLatestVersion", conflictVersion)}
              </Button>
            }
          />
        )}
        {error && conflictVersion === undefined && <Alert type="error" showIcon title={error} />}
      </Space>
    </Modal>
  );
}
