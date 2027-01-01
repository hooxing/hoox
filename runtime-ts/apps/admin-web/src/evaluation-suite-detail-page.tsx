import type { EvaluationReviewerModelOption, EvaluationSuiteDetail } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Space, Spin, Switch, Tabs, Tooltip } from "antd";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { displayError } from "./admin-error-message.js";
import { EvaluationCasesPanel } from "./evaluation-cases-panel.js";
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
import { EvaluationSuiteRecords } from "./evaluation-suite-records.js";
import { useAdminCopy } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

export interface EvaluationSuiteDetailPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly suiteId: string;
  readonly tab?: "cases" | "records";
  /** 直接打开这道题的编辑抽屉。 */
  readonly openCaseId?: string | undefined;
  readonly contentAccess?: boolean;
  readonly onBack: () => void;
  readonly onOpenLaunch: (suiteId: string) => void;
  readonly onOpenAgent: (definitionId: string) => void;
  readonly onCompare: (definitionId: string, batchIds: readonly [string, string]) => void;
  readonly onOpenRun?: (tenantId: string, runId: string) => void;
  readonly onTabChange?: (tab: "cases" | "records") => void;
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
  tab = "cases",
  openCaseId,
  contentAccess: forcedContentAccess,
  session,
  sessionToken,
  onBack,
  onOpenLaunch,
  onOpenAgent,
  onCompare,
  onOpenRun,
  onTabChange,
}: EvaluationSuiteDetailPageProps & {
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const purge = usePurgeEvaluationSession(session);
  const [activeTab, setActiveTab] = useState(tab);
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

  return (
    <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
      <WorkspacePageHead
        title={suite.name}
        parent={{ label: t("evaluationSuites"), onBack }}
        description={
          <span className="ev-meta">
            <strong>{t("evrCaseCount", suite.caseCount)}</strong>
            {suite.status === "archived" && <span className="ev-pill">{t("archived")}</span>}
            {suite.contentAccess && suite.reviewer && (
              <strong title={suite.reviewer.rubric}>
                {t("evrReviewer", suite.reviewer.model.modelId)}
              </strong>
            )}
            {suite.description}
          </span>
        }
        actions={
          <Space wrap>
            {!suite.contentAccess && (
              <Tooltip title={t("redactedViewNote")}>
                <Button>{t("redactedReadOnlyView")}</Button>
              </Tooltip>
            )}
            {suite.permissions.canWrite && suite.status === "active" && (
              <Button onClick={() => setEditMetaOpen(true)}>{t("suiteSettings")}</Button>
            )}
            {suite.permissions.canLaunch && suite.status === "active" && (
              <Button
                type="primary"
                disabled={suite.caseCount === 0}
                title={suite.caseCount === 0 ? t("addCaseBeforeRun") : undefined}
                onClick={() => onOpenLaunch(suite.suiteId)}
              >
                {t("evrLaunch")}
              </Button>
            )}
          </Space>
        }
      />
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
          const next = key === "records" ? "records" : "cases";
          setActiveTab(next);
          onTabChange?.(next);
        }}
        items={[
          {
            key: "cases",
            label: t("evrCasesTab", suite.caseCount),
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
                openCaseId={openCaseId}
              />
            ),
          },
          {
            key: "records",
            label:
              suite.usedDefinitionIds.length > 0
                ? `${t("evrRecordsTab")} ${suite.usedDefinitionIds.length}`
                : t("evrRecordsTab"),
            children: (
              <EvaluationSuiteRecords
                api={api}
                agents={agents}
                session={session}
                suiteId={suiteId}
                onAccessRevoked={revokeSession}
                onOpenAgent={onOpenAgent}
                onCompare={onCompare}
              />
            ),
          },
        ]}
      />

      {editMetaOpen && suite.contentAccess && (
        <SuiteSettingsModal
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

function SuiteSettingsModal({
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
  // 打开时的快照：保存只提交改过的字段。
  const [opened] = useState(suite);
  const [latestReviewer, setLatestReviewer] = useState(suite.reviewer);
  const [name, setName] = useState(opened.name);
  const [description, setDescription] = useState(opened.description);
  const initialModelKey = opened.reviewer ? reviewerModelKey(opened.reviewer.model) : undefined;
  const initialRubric = opened.reviewer?.rubric ?? "";
  const initialToolResults = opened.reviewer?.includeToolResults ?? false;
  const [selectedModelKey, setSelectedModelKey] = useState<string | undefined>(initialModelKey);
  const [rubric, setRubric] = useState(initialRubric);
  const [includeToolResults, setIncludeToolResults] = useState(initialToolResults);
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
      opened.reviewer &&
      initialModelKey !== undefined &&
      !entries.some((entry) => entry.key === initialModelKey)
    ) {
      entries.unshift({
        key: initialModelKey,
        model: opened.reviewer.model,
        label: t(
          "modelOptionConfigured",
          opened.reviewer.model.providerKey,
          opened.reviewer.model.modelId,
          opened.reviewer.model.providerRevision,
        ),
      });
    }
    return entries;
  }, [models, opened.reviewer, initialModelKey, t]);

  const selectedModel = modelOptions.find((item) => item.key === selectedModelKey)?.model;

  function changedFields() {
    const modelKept = selectedModelKey === initialModelKey;
    const rubricKept = rubric === initialRubric;
    const toolResultsKept = includeToolResults === initialToolResults;
    // 裁判配置只能整个提交：这次没动的子项取最新值，不把别人刚关掉的工具返回又打开。
    const kept = latestReviewer ?? undefined;
    const notes = ((rubricKept && kept ? kept.rubric : rubric) ?? "").trim();
    const reviewer = selectedModel
      ? {
          model: (modelKept && kept?.model) || selectedModel,
          ...(notes ? { rubric: notes } : {}),
          includeToolResults:
            toolResultsKept && kept ? (kept.includeToolResults ?? false) : includeToolResults,
        }
      : null;
    return {
      ...(name === opened.name ? {} : { name: name.trim() }),
      ...(description === opened.description ? {} : { description: description.trim() }),
      ...(modelKept && rubricKept && toolResultsKept ? {} : { reviewer }),
    };
  }

  const updateMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "update-suite-meta", suite.suiteId),
    mutationFn: (changes: ReturnType<typeof changedFields>) => {
      if (changes.name === "") throw new Error(t("suiteNameRequired"));
      return api.updateSuite(suite.suiteId, {
        expectedContentVersion: expectedVersion,
        changes,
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
      title={t("suiteSettings")}
      width={600}
      okText={t("save")}
      cancelText={t("cancel")}
      confirmLoading={updateMutation.isPending}
      onCancel={() => {
        if (!updateMutation.isPending) onClose();
      }}
      onOk={() => {
        setError(undefined);
        const changes = changedFields();
        if (Object.keys(changes).length === 0) onClose();
        else updateMutation.mutate(changes);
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
          <span>{t("judgeModel")}</span>
          <Select
            aria-label={t("judgeModel")}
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
        {selectedModel && (
          <>
            <div className="eval-field">
              <span>{t("judgeNotesOptional")}</span>
              <Input.TextArea
                aria-label={t("judgeNotesOptional")}
                autoSize={{ minRows: 3, maxRows: 8 }}
                placeholder={t("judgeNotesHint")}
                value={rubric}
                onChange={(event) => setRubric(event.target.value)}
              />
            </div>
            <div className="eval-switch-row">
              <Switch
                aria-label={t("judgeSeesToolResults")}
                checked={includeToolResults}
                onChange={setIncludeToolResults}
              />
              <span>
                <strong>{t("judgeSeesToolResults")}</strong>
                <small>{t("judgeSeesToolResultsNote", selectedModel.providerKey)}</small>
              </span>
            </div>
          </>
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
                  if (latest.contentAccess) setLatestReviewer(latest.reviewer);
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
