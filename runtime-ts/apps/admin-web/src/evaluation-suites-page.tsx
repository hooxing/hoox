import { RightOutlined } from "@ant-design/icons";
import { AgentAvatar } from "./agent-ui.js";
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
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  isAuthDenied,
  isContentVersionConflict,
  reviewerModelKey,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import { PlatformDate } from "./platform-page.js";

export interface EvaluationSuitesPageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly initialIncludeArchived?: boolean;
  readonly contentAccess?: boolean;
  readonly onOpenSuite: (suiteId: string, tab: "cases" | "records") => void;
  readonly onOpenLaunch: (suiteId?: string) => void;
  /** 只有一个 Agent 跑过时，从列表直接进它的评测记录。 */
  readonly onOpenAgent: (definitionId: string, suiteId: string) => void;
}

export function EvaluationSuitesPage(props: EvaluationSuitesPageProps) {
  const { session } = useEvaluationSessionIdentity(props.api, props.contentAccess);
  return <SessionSuitesPage key={session} session={session} {...props} />;
}

function SessionSuitesPage({
  api,
  agents,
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
  const [definitionId, setDefinitionId] = useState<string>();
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
  const canCreate = suitesQuery.data?.canCreate === true;
  const agentName = (id: string) => agentNameById.get(id) ?? t("agentNameUnavailable");

  return (
    <div className="admin-page agent-page-wide workspace-page eval-redesign-page">
      <WorkspacePageHead
        title={t("evaluationSuites")}
        titleId="eval-suites-title"
        description={suitesQuery.isPending ? <>{t("loadingSuites2")}</> : undefined}
        actions={
          <Space wrap>
            {canCreate && (
              <>
                <Button onClick={() => onOpenLaunch()}>{t("startRun")}</Button>
                <Button type="primary" onClick={() => setCreateOpen(true)}>
                  {t("newEvaluationSuite")}
                </Button>
              </>
            )}
          </Space>
        }
      />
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
                  <th>{t("evrRecordsTab")}</th>
                  <th>{t("updatedTime")}</th>
                  <th style={{ textAlign: "right" }}>{t("actions")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((suite) => {
                  const sharedAgentIds = suite.usedDefinitionIds;
                  return (
                    <tr key={suite.suiteId}>
                      <td className="eval-suite-name-cell">
                        <div className="eval-redesign-suite-title">
                          <button
                            type="button"
                            className="eval-redesign-link-btn"
                            onClick={() => onOpenSuite(suite.suiteId, "cases")}
                          >
                            {suite.name}
                          </button>
                          {suite.status === "archived" && <Tag>{t("archived")}</Tag>}
                        </div>
                        {suite.description && (
                          <div className="eval-redesign-muted-line">{suite.description}</div>
                        )}
                      </td>
                      <td className="eval-mono">{suite.caseCount}</td>
                      <td>
                        {sharedAgentIds[0] === undefined ? (
                          <Typography.Text type="secondary">{t("evrNeverRun")}</Typography.Text>
                        ) : (
                          <button
                            type="button"
                            className="ev-records-link"
                            onClick={() =>
                              sharedAgentIds.length === 1 && sharedAgentIds[0] !== undefined
                                ? onOpenAgent(sharedAgentIds[0], suite.suiteId)
                                : onOpenSuite(suite.suiteId, "records")
                            }
                          >
                            <span className="ev-avatars" aria-hidden="true">
                              {sharedAgentIds.slice(0, 3).map((id) => (
                                <AgentAvatar key={id} name={agentName(id)} size="sm" />
                              ))}
                            </span>
                            <span className="ev-records-name">
                              {sharedAgentIds.length === 1
                                ? agentName(sharedAgentIds[0])
                                : t("evrAgents", sharedAgentIds.length)}
                            </span>
                            <RightOutlined aria-hidden="true" />
                          </button>
                        )}
                      </td>
                      <td>
                        <PlatformDate value={suite.updatedAt} />
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <Space size={4}>
                          <Dropdown
                            trigger={["click"]}
                            menu={{
                              items: [
                                {
                                  key: "cases",
                                  label: t("testCase"),
                                  onClick: () => onOpenSuite(suite.suiteId, "cases"),
                                },
                                ...(canCreate && suite.status === "active"
                                  ? [
                                      {
                                        key: "launch",
                                        label: t("startRun"),
                                        disabled: suite.caseCount === 0,
                                        onClick: () => onOpenLaunch(suite.suiteId),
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
            onOpenSuite(suiteId, "cases");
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
              {t("archiveConsequence")}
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
