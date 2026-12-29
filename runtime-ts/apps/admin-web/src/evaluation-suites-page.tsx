import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { displayError } from "./admin-error-message.js";
import { agentOptionLabel, historyAgentOptions, toAgentOption } from "./agent-options.js";
import { zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import type { EvaluationReviewerModelOption, EvaluationSuiteSummary } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Dropdown,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  formatPassRate,
  isAuthDenied,
  isContentVersionConflict,
  reviewerModelKey,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import {
  lookupRevisionLabel,
  RevisionLabel,
  useAgentRevisionLabelMap,
} from "./evaluation-revision-labels.js";
import { PlatformDate } from "./platform-page.js";

export interface EvaluationAgentContext {
  readonly definitionId: string;
  readonly revisionId?: string | undefined;
}

export interface EvaluationSuitesPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly initialDefinitionId?: string;
  readonly initialRevisionId?: string;
  readonly initialIncludeArchived?: boolean;
  readonly contentAccess?: boolean;
  readonly onOpenSuite: (
    suiteId: string,
    tab?: "runs" | "cases",
    context?: EvaluationAgentContext,
  ) => void;
  readonly onOpenLaunch: (suiteId?: string, context?: EvaluationAgentContext) => void;
  readonly onOpenAgent?: (definitionId: string) => void;
}

export function EvaluationSuitesPage(props: EvaluationSuitesPageProps) {
  const { session } = useEvaluationSessionIdentity(props.api, props.contentAccess);
  return <SessionSuitesPage key={session} session={session} {...props} />;
}

function SessionSuitesPage({
  api,
  agents,
  initialDefinitionId,
  initialRevisionId,
  initialIncludeArchived,
  session,
  onOpenSuite,
  onOpenLaunch,
  onOpenAgent,
}: EvaluationSuitesPageProps & { readonly session: string }) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const purge = usePurgeEvaluationSession(session);
  const [search, setSearch] = useState("");
  const [definitionId, setDefinitionId] = useState<string | undefined>(initialDefinitionId);
  const [contextAgent, setContextAgent] = useState<EvaluationAgentContext | undefined>(() =>
    initialDefinitionId
      ? {
          definitionId: initialDefinitionId,
          ...(initialRevisionId ? { revisionId: initialRevisionId } : {}),
        }
      : undefined,
  );
  const [includeArchived, setIncludeArchived] = useState(initialIncludeArchived === true);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([undefined]);
  const [createOpen, setCreateOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<EvaluationSuiteSummary>();
  const [archiveError, setArchiveError] = useAdminNotice();
  const [notice, setNotice] = useAdminNotice();

  const archiveTrigger = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (archiveTarget) {
      archiveTrigger.current = `eval-suite-more-${archiveTarget.suiteId}`;
    } else if (archiveTrigger.current) {
      const target =
        document.getElementById(archiveTrigger.current) ??
        document.getElementById("eval-suites-title");
      target?.focus();
      archiveTrigger.current = undefined;
    }
  }, [archiveTarget]);

  const currentCursor = cursorHistory[cursorHistory.length - 1];

  const resetPagination = () => setCursorHistory([undefined]);

  const definitionsQuery = useQuery({
    queryKey: evaluationRedesignKey(session, "agents"),
    queryFn: () => agents.listAgentDefinitions(),
    staleTime: 30_000,
  });

  const suitesQuery = useQuery({
    queryKey: evaluationRedesignKey(
      session,
      "suites",
      search.trim(),
      definitionId ?? "",
      includeArchived,
      currentCursor ?? "",
    ),
    queryFn: () =>
      api.listSuites({
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(definitionId ? { definitionId } : {}),
        ...(includeArchived ? { includeArchived: true } : {}),
        ...(currentCursor ? { cursor: currentCursor } : {}),
        limit: 50,
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const reviewerModelsQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "reviewer-models-create"),
    queryFn: () => api.listReviewerModels(),
    enabled: createOpen,
  });

  useEffect(() => {
    if (isAuthDenied(suitesQuery.error) || isAuthDenied(reviewerModelsQuery.error)) {
      setCreateOpen(false);
      setArchiveTarget(undefined);
      purge();
    }
  }, [suitesQuery.error, reviewerModelsQuery.error, purge]);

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

  const archiveMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "archive-suite"),
    mutationFn: (suite: EvaluationSuiteSummary) =>
      api.archiveSuite(suite.suiteId, suite.contentVersion),
    onSuccess: async (result) => {
      setArchiveTarget(undefined);
      setArchiveError(undefined);
      setNotice(adminNotice("suiteArchived", result.contentVersion));
      await queryClient.invalidateQueries({
        queryKey: evaluationRedesignKey(session, "suites"),
      });
    },
    onError: (caught) => {
      if (isContentVersionConflict(caught)) {
        setArchiveError(adminNotice("refreshThenRetryArchive", errorNotice(caught)));
        return;
      }
      setArchiveError(errorNotice(caught, adminNotice("archiveSuiteError")));
    },
  });

  const items = suitesQuery.data?.items ?? [];
  const revisionMap = useAgentRevisionLabelMap({
    agents,
    session,
    definitionIds: [
      ...items.map((suite) => suite.recentBatch?.target.definitionId),
      contextAgent?.definitionId,
    ],
  });
  const canCreate = suitesQuery.data?.canCreate === true;
  const activeCount = items.filter((item) => item.status === "active").length;
  const totalCaseCount = items.reduce((sum, item) => sum + item.caseCount, 0);
  const contextAgentName = contextAgent
    ? (agentNameById.get(contextAgent.definitionId) ?? contextAgent.definitionId)
    : undefined;
  const contextRevisionInfo = contextAgent?.revisionId
    ? lookupRevisionLabel(revisionMap, contextAgent.definitionId, contextAgent.revisionId)
    : undefined;

  return (
    <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
      <WorkspacePageHead
        title={t("evaluationSuites")}
        titleId="eval-suites-title"
        description={
          suitesQuery.isPending ? (
            <>{t("loadingSuites2")}</>
          ) : suitesQuery.isError ? undefined : (
            <>{t("suitesPageSummary", items.length, activeCount, totalCaseCount)}</>
          )
        }
        actions={
          <Space wrap>
            {canCreate && (
              <>
                <Button onClick={() => onOpenLaunch(undefined, contextAgent)}>
                  {t("startRun")}
                </Button>
                <Button type="primary" onClick={() => setCreateOpen(true)}>
                  {t("newEvaluationSuite")}
                </Button>
              </>
            )}
          </Space>
        }
      />
      {contextAgent && (
        <section className="eval-context-strip" aria-label={t("sourceAgentContext")}>
          <div className="eval-context-strip-copy">
            <span>{t("contextAgentColon")}</span>
            <strong>{contextAgentName}</strong>
            {contextAgent.revisionId && (
              <RevisionLabel
                revisionId={contextAgent.revisionId}
                info={contextRevisionInfo}
                showCopy={false}
              />
            )}
            <span className="eval-context-strip-hint">{t("contextAgentHint")}</span>
          </div>
          <Space wrap size={8}>
            {onOpenAgent && (
              <Button size="small" onClick={() => onOpenAgent(contextAgent.definitionId)}>
                {t("backToAgentPublish")}
              </Button>
            )}
            <Button
              size="small"
              onClick={() => {
                setContextAgent(undefined);
                setDefinitionId(undefined);
                resetPagination();
              }}
            >
              {t("clearContext")}
            </Button>
          </Space>
        </section>
      )}

      {notice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setNotice(undefined)}
          title={notice}
        />
      )}

      <section className="eval-redesign-panel">
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <Input
              aria-label={t("searchSuites")}
              placeholder={t("searchSuitesPlaceholder")}
              allowClear
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                resetPagination();
              }}
              style={{ width: 240 }}
            />
            <Select
              aria-label={t("filterByAgentRun")}
              placeholder={t("suitesOfAllAgents")}
              allowClear
              showSearch={{ optionFilterProp: "label" }}
              virtual={false}
              value={definitionId}
              onChange={(value) => {
                setDefinitionId(value);
                resetPagination();
              }}
              style={{ width: 280, maxWidth: "100%" }}
              options={historyAgentOptions(
                (definitionsQuery.data?.items ?? []).map((item) =>
                  toAgentOption(
                    item,
                    item.revision?.displayName ??
                      (t === zh ? item.definition.id : t("agentNameUnavailable")),
                  ),
                ),
              ).map((option) => ({ value: option.id, label: agentOptionLabel(option, t) }))}
            />
            <Checkbox
              checked={includeArchived}
              onChange={(event) => {
                setIncludeArchived(event.target.checked);
                resetPagination();
              }}
            >
              {t("showArchived")}
            </Checkbox>
          </Space>
          <Button onClick={() => void suitesQuery.refetch()} loading={suitesQuery.isFetching}>
            {t("refresh")}
          </Button>
        </div>

        {suitesQuery.isError ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={
                isAuthDenied(suitesQuery.error)
                  ? t("suitesAccessError")
                  : displayError(suitesQuery.error, t)
              }
              action={<Button onClick={() => void suitesQuery.refetch()}>{t("retry")}</Button>}
            />
          </div>
        ) : suitesQuery.isPending ? (
          <div className="eval-redesign-state">
            <Spin aria-label={t("loadingSuites2")} />
          </div>
        ) : items.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description={t("noMatchingSuites")} />
          </div>
        ) : (
          <div className="eval-redesign-table-wrap">
            <table className="admin-table eval-redesign-table">
              <thead>
                <tr>
                  <th>{t("evaluationSuites")}</th>
                  <th>{t("caseCount")}</th>
                  <th>{t("agentsThatUsedIt")}</th>
                  <th>{t("latestEvaluationResult")}</th>
                  <th>{t("updatedTime")}</th>
                  <th style={{ textAlign: "right" }}>{t("actions")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((suite) => {
                  const recent = suite.recentBatch;
                  const sharedAgentIds = suite.usedDefinitionIds;
                  return (
                    <tr key={suite.suiteId}>
                      <td className="eval-suite-name-cell">
                        <div className="eval-redesign-suite-title">
                          <button
                            type="button"
                            className="eval-redesign-link-btn"
                            onClick={() => onOpenSuite(suite.suiteId, "runs", contextAgent)}
                          >
                            {suite.name}
                          </button>
                          <Tag className="eval-mono">v{suite.contentVersion}</Tag>
                          {suite.status === "archived" && <Tag>{t("archived")}</Tag>}
                        </div>
                        {suite.description && (
                          <div className="eval-redesign-muted-line">{suite.description}</div>
                        )}
                      </td>
                      <td className="eval-mono">{suite.caseCount}</td>
                      <td>
                        {sharedAgentIds.length === 0 ? (
                          <Typography.Text type="secondary">{t("noAgentRunsYet")}</Typography.Text>
                        ) : (
                          <Space wrap size={4}>
                            {sharedAgentIds.map((id) =>
                              onOpenAgent ? (
                                <Button
                                  key={id}
                                  size="small"
                                  type="link"
                                  className="eval-suite-agent-link"
                                  onClick={() => onOpenAgent(id)}
                                >
                                  {agentNameById.get(id) ?? id}
                                </Button>
                              ) : (
                                <Tag key={id}>{agentNameById.get(id) ?? id}</Tag>
                              ),
                            )}
                          </Space>
                        )}
                      </td>
                      <td>
                        {recent ? (
                          <div className="eval-redesign-recent-batch">
                            <Space size={6} wrap>
                              <Tag color={recent.status === "failed" ? "error" : "default"}>
                                {batchStatusLabels(t)[recent.status]}
                              </Tag>
                              <strong className="eval-mono">
                                {formatPassRate(recent.passRate)}
                              </strong>
                            </Space>
                            <div className="eval-redesign-muted-line eval-target-inline">
                              <span>
                                {agentNameById.get(recent.target.definitionId) ??
                                  recent.target.definitionId}
                              </span>
                              <span>·</span>
                              <RevisionLabel
                                revisionId={recent.target.revisionId}
                                info={lookupRevisionLabel(
                                  revisionMap,
                                  recent.target.definitionId,
                                  recent.target.revisionId,
                                )}
                                fallbackStatus={recent.target.revisionStatus}
                                batchId={recent.batchId}
                              />
                            </div>
                          </div>
                        ) : (
                          <Typography.Text type="secondary">{t("noRunsYet")}</Typography.Text>
                        )}
                      </td>
                      <td>
                        <PlatformDate value={suite.updatedAt} />
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <Space size={4}>
                          <Button
                            size="small"
                            type="link"
                            onClick={() => onOpenSuite(suite.suiteId, "runs", contextAgent)}
                          >
                            {t("resultsMatrixTitle")}
                          </Button>
                          <Dropdown
                            trigger={["click"]}
                            menu={{
                              items: [
                                {
                                  key: "cases",
                                  label: t("testCase"),
                                  onClick: () => onOpenSuite(suite.suiteId, "cases", contextAgent),
                                },
                                ...(canCreate && suite.status === "active"
                                  ? [
                                      {
                                        key: "launch",
                                        label: t("startRun"),
                                        disabled: suite.caseCount === 0,
                                        onClick: () => onOpenLaunch(suite.suiteId, contextAgent),
                                      },
                                      {
                                        key: "archive",
                                        label: t("archive"),
                                        danger: true,
                                        onClick: () => {
                                          setArchiveError(undefined);
                                          setArchiveTarget(suite);
                                        },
                                      },
                                    ]
                                  : []),
                              ],
                            }}
                          >
                            <Button
                              id={`eval-suite-more-${suite.suiteId}`}
                              size="small"
                              aria-label={t("moreActionsFor", suite.name)}
                            >
                              ⋯
                            </Button>
                          </Dropdown>
                        </Space>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(cursorHistory.length > 1 || suitesQuery.data?.nextCursor) && (
          <div className="eval-redesign-footer">
            <Button
              disabled={cursorHistory.length <= 1 || suitesQuery.isFetching}
              onClick={() => setCursorHistory((prev) => prev.slice(0, -1))}
            >
              {t("previousPage")}
            </Button>
            <Button
              disabled={!suitesQuery.data?.nextCursor || suitesQuery.isFetching}
              onClick={() => {
                const next = suitesQuery.data?.nextCursor;
                if (next) setCursorHistory((prev) => [...prev, next]);
              }}
            >
              {t("nextPage")}
            </Button>
          </div>
        )}
      </section>

      {createOpen && (
        <CreateSuiteModal
          api={api}
          session={session}
          models={
            reviewerModelsQuery.data?.contentAccess ? reviewerModelsQuery.data.models : undefined
          }
          onClose={() => setCreateOpen(false)}
          onCreated={async (suiteId) => {
            setCreateOpen(false);
            await queryClient.invalidateQueries({
              queryKey: evaluationRedesignKey(session, "suites"),
            });
            onOpenSuite(suiteId, "cases", contextAgent);
          }}
        />
      )}

      {archiveTarget && (
        <Modal
          open
          focusable={{ focusTriggerAfterClose: false }}
          title={t("archiveSuiteTitle", archiveTarget.name)}
          okText={t("confirmArchive")}
          cancelText={t("cancel")}
          okButtonProps={{ danger: true }}
          confirmLoading={archiveMutation.isPending}
          onCancel={() => {
            if (!archiveMutation.isPending) {
              setArchiveTarget(undefined);
              setArchiveError(undefined);
            }
          }}
          onOk={() => archiveMutation.mutate(archiveTarget)}
        >
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Typography.Paragraph style={{ margin: 0 }}>
              {t("archiveConsequence", " ")}
              <code className="eval-mono">v{archiveTarget.contentVersion}</code>。
            </Typography.Paragraph>
            {archiveError && <Alert type="error" showIcon title={archiveError} />}
          </Space>
        </Modal>
      )}
    </div>
  );
}

function CreateSuiteModal({
  api,
  session,
  models,
  onClose,
  onCreated,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly models: readonly EvaluationReviewerModelOption[] | undefined;
  readonly onClose: () => void;
  readonly onCreated: (suiteId: string) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedModelKey, setSelectedModelKey] = useState<string>();
  const [rubric, setRubric] = useState("");
  const [error, setError] = useAdminNotice();

  const createMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "create-suite"),
    mutationFn: () => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error(t("suiteNameMissing"));
      const matchedModel = models?.find((item) => reviewerModelKey(item) === selectedModelKey);
      if (matchedModel && rubric.trim().length === 0) {
        throw new Error(t("criteriaRequiredWithJudge"));
      }
      return api.createSuite({
        name: trimmedName,
        description: description.trim(),
        ...(matchedModel ? { reviewer: { model: matchedModel, rubric: rubric.trim() } } : {}),
      });
    },
    onSuccess: async (created) => {
      await onCreated(created.suiteId);
    },
    onError: (caught) => {
      setError(errorNotice(caught, adminNotice("suiteCreateError")));
    },
  });

  return (
    <Modal
      open
      title={t("newEvaluationSuite")}
      okText={t("createAndOpenCases")}
      cancelText={t("cancel")}
      confirmLoading={createMutation.isPending}
      onCancel={() => {
        if (!createMutation.isPending) onClose();
      }}
      onOk={() => {
        setError(undefined);
        createMutation.mutate();
      }}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={12}>
        <div className="eval-field">
          <span>{t("suiteName")}</span>
          <Input
            aria-label={t("newSuiteName")}
            placeholder={t("newSuiteNamePlaceholder")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>{t("purposeDescription")}</span>
          <Input.TextArea
            aria-label={t("newSuiteDescription")}
            rows={3}
            placeholder={t("newSuiteDescriptionPlaceholder")}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {models && (
          <>
            <div className="eval-field">
              <span>{t("defaultJudgeModelOptional")}</span>
              <Select
                aria-label={t("newSuiteJudgeModel")}
                allowClear
                placeholder={t("judgeModelNeededHint")}
                value={selectedModelKey}
                onChange={setSelectedModelKey}
                options={models.map((item) => ({
                  value: reviewerModelKey(item),
                  label: `${item.providerKey} · ${item.modelId} (rev ${item.providerRevision})`,
                }))}
              />
            </div>
            {selectedModelKey && (
              <div className="eval-field">
                <span>{t("generalGradingCriteria")}</span>
                <Input.TextArea
                  aria-label={t("newSuiteCriteria")}
                  rows={3}
                  placeholder={t("newSuiteCriteriaPlaceholder")}
                  value={rubric}
                  onChange={(event) => setRubric(event.target.value)}
                />
              </div>
            )}
          </>
        )}
        {error && <Alert type="error" showIcon title={error} />}
      </Space>
    </Modal>
  );
}
