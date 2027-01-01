import type { EvaluationCasesUpdate, EvaluationSuiteDetail } from "@hoox/protocol";
import { evaluationCaseFileLimits } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { displayError } from "./admin-error-message.js";
import {
  type CaseValue,
  EvaluationCaseDrawer,
  type VisibleCaseItem,
} from "./evaluation-case-drawer.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  caseFileIssueCodeLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  isAttachmentsConfirmConflict,
  isAuthDenied,
  isContentVersionConflict,
  isInvalidCaseFileError,
  triggerBlobDownload,
  useProtectedDownloadGuard,
} from "./evaluation-redesign-session.js";
import { EvaluationRedesignThreadImportModal } from "./evaluation-redesign-thread-import-modal.js";
import { useAdminCopy } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";

type UpdateOperation = EvaluationCasesUpdate["operations"][number];
type AttachmentWriteItem = Extract<
  UpdateOperation,
  { readonly op: "update" }
>["changes"]["attachments"];
type CaseAttachment = VisibleCaseItem["content"]["attachments"][number];

/** 打开抽屉时记下内容版本，保存时据此发现别人改过。 */
type Editing = { readonly item: VisibleCaseItem | undefined };

function serializeUpdateAttachments(
  attachments: readonly CaseAttachment[],
): NonNullable<AttachmentWriteItem> {
  return attachments.map((att) => {
    if (att.kind === "protected_copy") {
      return { kind: "protected_copy", copyId: att.copyId };
    }
    if (att.kind === "resource") {
      return { kind: "resource", resourceId: att.resourceId, versionId: att.versionId };
    }
    return { kind: "artifact", artifactId: att.artifactId };
  });
}

function saveOperation(
  item: VisibleCaseItem | undefined,
  value: CaseValue,
  changed: readonly (keyof CaseValue)[],
): UpdateOperation {
  const { goal, maxTurns, toolResponses, attachments, ...base } = value;
  if (!item) {
    return {
      op: "add",
      value: {
        ...base,
        ...(goal === undefined ? {} : { goal, maxTurns }),
        ...(toolResponses.length > 0 ? { toolResponses } : {}),
        attachments: [],
      },
    };
  }
  const next = {
    ...value,
    goal: goal ?? null,
    attachments: serializeUpdateAttachments(attachments),
  };
  return {
    op: "update",
    caseId: item.caseId,
    changes: Object.fromEntries(changed.map((key) => [key, next[key]])),
  };
}

export interface EvaluationCasesPanelProps {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly suite: EvaluationSuiteDetail;
  readonly hadContentAccess: boolean;
  readonly onAccessRevoked: () => void;
  readonly onSuiteMutated: () => Promise<void>;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
  /** 从结果页「改这题的检查项」进来时直接打开这一题。 */
  readonly openCaseId?: string | undefined;
}

export function EvaluationCasesPanel({
  api,
  session,
  sessionToken,
  suite,
  hadContentAccess,
  onAccessRevoked,
  onSuiteMutated,
  onOpenRun,
  openCaseId,
}: EvaluationCasesPanelProps) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([undefined]);
  const [pinnedVersion, setPinnedVersion] = useState<number | undefined>(undefined);
  const [searchFilter, setSearchFilter] = useState("");
  const [editing, setEditing] = useState<Editing>();
  const [expectedVersion, setExpectedVersion] = useState(suite.contentVersion);
  const [versionConflict, setVersionConflict] = useState<{
    readonly currentContentVersion: number;
  }>();
  const [notice, setNotice] = useAdminNotice();
  const [errorMessage, setErrorMessage] = useAdminNotice();
  const [threadImportOpen, setThreadImportOpen] = useState(false);
  const [fileImportOpen, setFileImportOpen] = useState(false);
  const [exportConfirm, setExportConfirm] = useState<{
    readonly format: "csv" | "jsonl";
    readonly affectedCaseCount: number;
  }>();
  const [exporting, setExporting] = useState(false);

  const currentCursor = cursorHistory[cursorHistory.length - 1];
  const canEdit = suite.contentAccess && suite.permissions.canWrite && suite.status === "active";
  const canExport = suite.contentAccess && suite.permissions.canExport;

  const casesQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(
      session,
      "cases",
      suite.suiteId,
      currentCursor ?? "",
      pinnedVersion ?? "",
    ),
    queryFn: () =>
      api.listCases(suite.suiteId, {
        limit: 50,
        ...(currentCursor === undefined ? {} : { cursor: currentCursor }),
        ...(pinnedVersion === undefined ? {} : { contentVersion: pinnedVersion }),
      }),
  });

  const importAccessQuery = useQuery({
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(session, "import-source-access"),
    queryFn: () => api.getImportSourceAccess(),
    enabled: canEdit,
  });

  const casesConfirmed = casesQuery.isSuccess && casesQuery.isFetchedAfterMount;
  const casesData = casesConfirmed ? casesQuery.data : undefined;

  // 抽屉没开时跟随最新内容版本；打开后固定，避免覆盖别人的修改。
  useEffect(() => {
    if (casesData && !editing) setExpectedVersion(casesData.contentVersion);
  }, [casesData, editing]);

  const closeEditor = () => {
    setEditing(undefined);
    setVersionConflict(undefined);
    setErrorMessage(undefined);
  };

  const requestedCase = useRef(openCaseId);
  useEffect(() => {
    const wanted = requestedCase.current;
    if (!wanted || !casesData?.contentAccess) return;
    const found = casesData.items.find((item) => item.caseId === wanted);
    if (found) {
      requestedCase.current = undefined;
      if ("content" in found) setEditing({ item: found });
    } else if (casesData.nextCursor) {
      setPinnedVersion(casesData.contentVersion);
      setCursorHistory((history) => [...history, casesData.nextCursor]);
    } else requestedCase.current = undefined;
  }, [casesData]);

  const canImportFromThread =
    canEdit &&
    importAccessQuery.isSuccess &&
    importAccessQuery.isFetchedAfterMount &&
    importAccessQuery.data.contentAccess;

  const authMismatch =
    (casesConfirmed && casesData?.contentAccess !== suite.contentAccess) ||
    (hadContentAccess && casesConfirmed && casesData?.contentAccess === false) ||
    (canEdit &&
      importAccessQuery.isSuccess &&
      importAccessQuery.isFetchedAfterMount &&
      !importAccessQuery.data.contentAccess &&
      threadImportOpen);

  const authRejected =
    isAuthDenied(casesQuery.error) || isAuthDenied(importAccessQuery.error) || authMismatch;

  const downloadScope =
    casesConfirmed && casesData?.contentAccess && !authRejected
      ? `cases:${suite.suiteId}`
      : undefined;

  const { abortAll, runDownload } = useProtectedDownloadGuard(
    downloadScope,
    sessionToken,
    onAccessRevoked,
  );

  useLayoutEffect(() => {
    if (!canImportFromThread) setThreadImportOpen(false);
  }, [canImportFromThread]);

  useLayoutEffect(() => {
    if (authRejected) {
      abortAll();
      setThreadImportOpen(false);
      setFileImportOpen(false);
      setExportConfirm(undefined);
      setEditing(undefined);
      onAccessRevoked();
    }
  }, [authRejected, abortAll, onAccessRevoked]);

  const saveMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "update-cases", suite.suiteId),
    mutationFn: (payload: EvaluationCasesUpdate) => api.updateCases(suite.suiteId, payload),
    onSuccess: async (result) => {
      setEditing(undefined);
      setVersionConflict(undefined);
      setErrorMessage(undefined);
      setPinnedVersion(undefined);
      setExpectedVersion(result.contentVersion);
      setNotice(adminNotice("casesSaved", result.changedCaseIds.length, result.contentVersion));
      await Promise.all([
        onSuiteMutated(),
        queryClient.invalidateQueries({
          queryKey: evaluationRedesignKey(session, "cases", suite.suiteId),
        }),
      ]);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) {
        abortAll();
        onAccessRevoked();
        return;
      }
      if (isContentVersionConflict(caught)) {
        // 版本冲突时保留全部未提交编辑，绝不自动覆盖新版本。
        setVersionConflict({ currentContentVersion: caught.details.currentContentVersion });
        setErrorMessage(undefined);
        return;
      }
      setErrorMessage(displayError(caught, t, t("casesSaveError")));
    },
  });

  function write(operation: UpdateOperation) {
    setErrorMessage(undefined);
    saveMutation.mutate({ expectedContentVersion: expectedVersion, operations: [operation] });
  }

  async function refreshLatestAfterConflict() {
    setPinnedVersion(undefined);
    setCursorHistory([undefined]);
    try {
      const fresh = await api.listCases(suite.suiteId, { limit: 50 });
      if (hadContentAccess && !fresh.contentAccess) {
        onAccessRevoked();
        return;
      }
      queryClient.setQueryData(
        evaluationRedesignKey(session, "cases", suite.suiteId, "", ""),
        fresh,
      );
      setExpectedVersion(fresh.contentVersion);
      setVersionConflict(undefined);
      await onSuiteMutated();
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      setErrorMessage(displayError(caught, t, t("refreshLatestError")));
    }
  }

  async function handleDownloadAttachment(caseId: string, copyId: string, name: string) {
    if (!downloadScope) return;
    setErrorMessage(undefined);
    try {
      await runDownload(
        downloadScope,
        (signal) => api.downloadAttachment(suite.suiteId, caseId, copyId, signal),
        (blob) => triggerBlobDownload(blob, name),
      );
    } catch (caught) {
      if (!isAuthDenied(caught)) {
        setErrorMessage(displayError(caught, t, t("protectedDownloadError")));
      }
    }
  }

  async function handleExport(format: "csv" | "jsonl", omitAttachments = false) {
    if (!downloadScope || exporting) return;
    setExporting(true);
    setErrorMessage(undefined);
    try {
      await runDownload(
        downloadScope,
        (signal) =>
          api.exportCaseFile(
            suite.suiteId,
            {
              format,
              contentVersion: casesData?.contentVersion ?? expectedVersion,
              ...(omitAttachments ? { attachments: "omit" as const } : {}),
            },
            signal,
          ),
        (exported) => {
          const blob = new Blob([exported.content], { type: exported.contentType });
          const filename =
            exported.filename ?? `${suite.suiteId}-v${exported.contentVersion}.${format}`;
          triggerBlobDownload(blob, filename);
          setExportConfirm(undefined);
          setNotice(
            adminNotice(
              "exportedCases",
              exported.contentVersion,
              format.toUpperCase(),
              exported.nextCursor ? t("exportedCurrentPage") : "",
            ),
          );
        },
      );
    } catch (caught) {
      if (isAuthDenied(caught)) return;
      if (isAttachmentsConfirmConflict(caught)) {
        setExportConfirm({
          format,
          affectedCaseCount: caught.details.affectedCaseCount,
        });
        return;
      }
      if (isContentVersionConflict(caught)) {
        setErrorMessage(adminNotice("refreshBeforeExport", errorNotice(caught)));
        return;
      }
      setErrorMessage(displayError(caught, t, t("exportCasesError")));
    } finally {
      setExporting(false);
    }
  }

  const visibleItems = useMemo(() => {
    if (!casesData) return [];
    const term = searchFilter.trim().toLowerCase();
    if (!term) return casesData.items;
    return casesData.items.filter((item) => {
      if (item.name.toLowerCase().includes(term) || item.caseId.toLowerCase().includes(term)) {
        return true;
      }
      if (casesData.contentAccess && "content" in item) {
        return item.content.inputText.toLowerCase().includes(term);
      }
      return false;
    });
  }, [casesData, searchFilter]);

  const notices = (versionConflict || errorMessage) && (
    <>
      {versionConflict && (
        <Alert
          type="warning"
          showIcon
          title={t("versionConflictSuiteUpdated", versionConflict.currentContentVersion)}
          description={t("unsavedEditsKeptNote")}
          action={
            <Button size="small" onClick={() => void refreshLatestAfterConflict()}>
              {t("loadLatestKeepDraft")}
            </Button>
          }
        />
      )}
      {errorMessage && <Alert type="error" showIcon title={errorMessage} />}
    </>
  );
  const checkSummary = (assertions: VisibleCaseItem["content"]["assertions"]) => {
    if (assertions.length === 0) return t("noAssertions");
    const required = assertions.filter((assertion) => assertion.required ?? true).length;
    return required > 0
      ? t("checkCountRequired", assertions.length, required)
      : t("checkCountNoRequired", assertions.length);
  };

  return (
    <div className="eval-redesign-section">
      {notice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setNotice(undefined)}
          title={notice}
        />
      )}
      {!editing && notices}

      <section className="eval-redesign-panel" aria-label={t("caseTableEditor")}>
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <Input
              aria-label={t("filterCasesOnPage")}
              placeholder={t("filterCasesPlaceholder")}
              allowClear
              value={searchFilter}
              onChange={(event) => setSearchFilter(event.target.value)}
              style={{ width: 260 }}
            />
          </Space>

          <Space wrap>
            {(canEdit || canExport) && (
              <details className="eval-case-transfers">
                <summary>{t("importAndExport")}</summary>
                <Space wrap>
                  {canEdit && (
                    <>
                      <Tooltip
                        trigger={["hover", "focus"]}
                        title={
                          canImportFromThread
                            ? undefined
                            : importAccessQuery.isError
                              ? t("contentAccessCheckError")
                              : importAccessQuery.isPending
                                ? t("checkingImportPermission")
                                : t("noImportPermission")
                        }
                      >
                        <span tabIndex={canImportFromThread ? undefined : 0}>
                          <Button
                            disabled={!canImportFromThread}
                            onClick={() => setThreadImportOpen(true)}
                          >
                            {t("importFromConversation")}
                          </Button>
                        </span>
                      </Tooltip>
                      <Button onClick={() => setFileImportOpen(true)}>{t("importCsvJsonl")}</Button>
                    </>
                  )}
                  {canExport && (
                    <>
                      <Button loading={exporting} onClick={() => void handleExport("jsonl")}>
                        {t("exportJsonl")}
                      </Button>
                      <Button loading={exporting} onClick={() => void handleExport("csv")}>
                        {t("exportCsv")}
                      </Button>
                    </>
                  )}
                </Space>
              </details>
            )}
            {canEdit && (
              <Button onClick={() => setEditing({ item: undefined })}>{t("addCasePlus")}</Button>
            )}
          </Space>
        </div>

        {casesQuery.isError && !authRejected ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={displayError(casesQuery.error, t)}
              action={
                isContentVersionConflict(casesQuery.error) ? (
                  <Button
                    onClick={() => {
                      setPinnedVersion(undefined);
                      setCursorHistory([undefined]);
                    }}
                  >
                    {t("refreshToLatest")}
                  </Button>
                ) : (
                  <Button onClick={() => void casesQuery.refetch()}>{t("retry")}</Button>
                )
              }
            />
          </div>
        ) : !casesData ? (
          <div className="eval-redesign-state">
            <Spin aria-label={t("loadingCases")} />
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description={t("noCasesYet")} />
          </div>
        ) : (
          <div className="eval-redesign-table-wrap">
            <table className="admin-table eval-redesign-table eval-cases-table">
              <thead>
                <tr>
                  <th className="eval-cases-col-name">{t("caseName")}</th>
                  <th>{t("userInput")}</th>
                  <th className="eval-cases-col-checks">{t("checks")}</th>
                  <th className="eval-cases-col-action" aria-label={t("actions")} />
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  if (!casesData.contentAccess || !("content" in item)) {
                    return (
                      <tr key={item.caseId}>
                        <td>
                          <strong>{item.name}</strong>
                        </td>
                        <td colSpan={2}>
                          <Typography.Text type="secondary">
                            {t("noContentAccessHidden")}
                          </Typography.Text>
                        </td>
                        <td>
                          <Tag>{t("redactedReadOnly")}</Tag>
                        </td>
                      </tr>
                    );
                  }
                  const { source, inputText, assertions, attachments, goal, priorTurns } =
                    item.content;
                  const open = () => setEditing({ item });
                  return (
                    <tr key={item.caseId} className="eval-case-row" onClick={open}>
                      <td>
                        <button type="button" className="eval-redesign-link-btn">
                          {item.name}
                        </button>
                        <span className="eval-case-meta">
                          {source &&
                            (onOpenRun ? (
                              <button
                                type="button"
                                className="eval-case-source"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onOpenRun(source.tenantId, source.runId);
                                }}
                              >
                                {t("fromRealConversation")}
                              </button>
                            ) : (
                              <span>{t("fromRealConversation")}</span>
                            ))}
                          {goal !== undefined && <span>{t("evalMultiTurnToggle")}</span>}
                          {priorTurns && priorTurns.length > 0 && (
                            <span>{t("includesPriorTurns", priorTurns.length)}</span>
                          )}
                          {attachments.length > 0 && (
                            <span>{t("caseAttachmentsCount", attachments.length)}</span>
                          )}
                        </span>
                      </td>
                      <td className="eval-case-input">
                        <span title={inputText}>{inputText}</span>
                      </td>
                      <td className="eval-case-checkcount">{checkSummary(assertions)}</td>
                      <td>
                        <Button size="small" type="text">
                          {canEdit ? t("edit") : t("view")}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(cursorHistory.length > 1 || casesData?.nextCursor) && (
          <div className="eval-redesign-footer">
            <Button
              disabled={cursorHistory.length <= 1 || casesQuery.isFetching}
              onClick={() => {
                setCursorHistory((prev) => {
                  const next = prev.slice(0, -1);
                  if (next.length <= 1) setPinnedVersion(undefined);
                  return next;
                });
              }}
            >
              {t("previousPage")}
            </Button>
            <Button
              disabled={!casesData?.nextCursor || casesQuery.isFetching}
              onClick={() => {
                if (!casesData?.nextCursor) return;
                if (pinnedVersion === undefined) setPinnedVersion(casesData.contentVersion);
                setCursorHistory((prev) => [...prev, casesData.nextCursor]);
              }}
            >
              {t("nextPage")}
            </Button>
          </div>
        )}
      </section>

      {editing && (
        <EvaluationCaseDrawer
          key={editing.item?.caseId ?? "new"}
          item={editing.item}
          readOnly={!canEdit}
          suiteHasRubric={Boolean(suite.contentAccess && suite.reviewer?.rubric)}
          saving={saveMutation.isPending}
          notices={notices}
          onSave={(value, changed) => {
            if (editing.item && changed.length === 0) closeEditor();
            else write(saveOperation(editing.item, value, changed));
          }}
          onRetire={() => {
            if (editing.item) write({ op: "retire", caseId: editing.item.caseId });
          }}
          onClose={closeEditor}
          onDownload={(copyId, name) => {
            if (editing.item) void handleDownloadAttachment(editing.item.caseId, copyId, name);
          }}
          onOpenRun={onOpenRun}
        />
      )}

      <EvaluationRedesignThreadImportModal
        open={threadImportOpen && canImportFromThread}
        suiteId={suite.suiteId}
        suiteName={suite.name}
        expectedContentVersion={expectedVersion}
        api={api}
        onClose={() => setThreadImportOpen(false)}
        onAccessRevoked={onAccessRevoked}
        onImported={async (result) => {
          setExpectedVersion(result.contentVersion);
          setNotice(
            adminNotice(
              "caseImported",
              result.testCase.name,
              result.auditId,
              result.contentVersion,
            ),
          );
          await Promise.all([
            onSuiteMutated(),
            queryClient.invalidateQueries({
              queryKey: evaluationRedesignKey(session, "cases", suite.suiteId),
            }),
          ]);
        }}
      />

      {fileImportOpen && canEdit && (
        <CaseFileImportModal
          api={api}
          suiteId={suite.suiteId}
          expectedContentVersion={expectedVersion}
          onClose={() => setFileImportOpen(false)}
          onAccessRevoked={onAccessRevoked}
          onCommitted={async (contentVersion, count) => {
            setFileImportOpen(false);
            setExpectedVersion(contentVersion);
            setNotice(adminNotice("batchImported", count, contentVersion));
            await Promise.all([
              onSuiteMutated(),
              queryClient.invalidateQueries({
                queryKey: evaluationRedesignKey(session, "cases", suite.suiteId),
              }),
            ]);
          }}
        />
      )}

      {exportConfirm && (
        <Modal
          open
          title={t("confirmTextOnlyExport")}
          okText={t("confirmExportNoAttachments")}
          cancelText={t("cancel")}
          confirmLoading={exporting}
          onCancel={() => {
            if (!exporting) setExportConfirm(undefined);
          }}
          onOk={() => void handleExport(exportConfirm.format, true)}
        >
          <Alert
            type="warning"
            showIcon
            title={t("exportHasAttachments", exportConfirm.affectedCaseCount)}
            description={t("exportOmitsNote")}
          />
        </Modal>
      )}
    </div>
  );
}

function CaseFileImportModal({
  api,
  suiteId,
  expectedContentVersion,
  onClose,
  onAccessRevoked,
  onCommitted,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly suiteId: string;
  readonly expectedContentVersion: number;
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onCommitted: (contentVersion: number, addedCount: number) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const [format, setFormat] = useState<"jsonl" | "csv">("jsonl");
  const [content, setContent] = useState("");
  const [version, setVersion] = useState(expectedContentVersion);
  const [report, setReport] = useState<{
    readonly valid: boolean;
    readonly rowCount: number;
    readonly issues: readonly {
      readonly row: number;
      readonly field: string;
      readonly path?: string;
      readonly code:
        | "INVALID_HEADER"
        | "INVALID_ROW"
        | "INVALID_JSON"
        | "INVALID_FIELD"
        | "LIMIT_EXCEEDED"
        | "REGEX_INVALID";
    }[];
    readonly hasMoreIssues: boolean;
  }>();
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useAdminNotice();

  async function validateFile() {
    setBusy(true);
    setError(undefined);
    setReport(undefined);
    try {
      const result = await api.importCaseFile(suiteId, { format, mode: "validate" }, content);
      if (result.mode === "validate") setReport(result.report);
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      if (isInvalidCaseFileError(caught)) {
        setReport(caught.details.report);
        setError(errorNotice(caught));
        return;
      }
      setError(errorNotice(caught, adminNotice("importValidateError")));
    } finally {
      setBusy(false);
    }
  }

  async function commitFile() {
    setBusy(true);
    setError(undefined);
    setConflictVersion(undefined);
    try {
      const result = await api.importCaseFile(
        suiteId,
        { format, mode: "commit", expectedContentVersion: version },
        content,
      );
      if (result.mode === "commit") {
        await onCommitted(result.contentVersion, result.addedCaseIds.length);
      }
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      if (isContentVersionConflict(caught)) {
        setConflictVersion(caught.details.currentContentVersion);
        setError(errorNotice(caught));
        return;
      }
      if (isInvalidCaseFileError(caught)) {
        setReport(caught.details.report);
      }
      setError(errorNotice(caught, adminNotice("importSubmitError")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={t("bulkImportTitle")}
      width={720}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={busy} onClick={onClose}>
          {t("cancel")}
        </Button>,
        <Button
          key="validate"
          loading={busy}
          disabled={!content.trim()}
          onClick={() => void validateFile()}
        >
          {t("validateFile")}
        </Button>,
        <Button
          key="commit"
          type="primary"
          loading={busy}
          disabled={!report?.valid}
          onClick={() => void commitFile()}
        >
          {t("confirmAppendImport")}
        </Button>,
      ]}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={12}>
        <Segmented
          aria-label={t("importFileFormat")}
          value={format}
          onChange={(value) => {
            setFormat(value as "jsonl" | "csv");
            setReport(undefined);
            setError(undefined);
          }}
          options={[
            { label: "JSONL（application/x-ndjson）", value: "jsonl" },
            { label: "CSV v1（text/csv）", value: "csv" },
          ]}
        />
        <Typography.Text type="secondary">
          {t(
            "importLimits",
            evaluationCaseFileLimits.maxRows,
            Math.round(evaluationCaseFileLimits.maxBytes / (1024 * 1024)),
            " ",
          )}
          {format === "csv" ? t("csvHeaderHint") : t("jsonlRowHint")}
        </Typography.Text>
        <label className="eval-field">
          <span>{t("selectLocalFile")}</span>
          <input
            type="file"
            accept={format === "csv" ? ".csv,text/csv" : ".jsonl,.ndjson,application/x-ndjson"}
            onChange={async (event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              setContent(await file.text());
              setReport(undefined);
              setError(undefined);
            }}
          />
        </label>
        <Input.TextArea
          aria-label={t("importFileContent")}
          rows={10}
          className="eval-mono"
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            setReport(undefined);
            setError(undefined);
          }}
          placeholder={format === "csv" ? t("csvExample") : t("jsonlExample")}
        />
        {report && (
          <Alert
            type={report.valid ? "success" : "error"}
            showIcon
            title={
              report.valid
                ? t("importValidated", report.rowCount)
                : t(
                    "importValidationErrors",
                    report.issues.length,
                    report.hasMoreIssues ? t("showingFirstIssues") : "",
                  )
            }
            description={
              report.issues.length > 0 ? (
                <ul className="eval-issue-list">
                  {report.issues.map((issue) => {
                    const before = report.issues
                      .slice(0, report.issues.indexOf(issue))
                      .filter(
                        (entry) =>
                          entry.row === issue.row &&
                          entry.field === issue.field &&
                          entry.code === issue.code,
                      ).length;
                    return (
                      <li key={`${issue.row}-${issue.field}-${issue.code}-${before}`}>
                        {t("rowField", issue.row)}
                        <code className="eval-mono">{issue.path ?? issue.field}</code> ·{" "}
                        {caseFileIssueCodeLabels(t)[issue.code] ?? issue.code}
                      </li>
                    );
                  })}
                </ul>
              ) : undefined
            }
          />
        )}
        {conflictVersion !== undefined && (
          <Alert
            type="warning"
            showIcon
            title={t("versionConflictSuiteUpdated", conflictVersion)}
            action={
              <Button
                size="small"
                onClick={() => {
                  setVersion(conflictVersion);
                  setConflictVersion(undefined);
                  setError(undefined);
                }}
              >
                {t("syncLatestVersion", conflictVersion)}
              </Button>
            }
          />
        )}
        {error && conflictVersion === undefined && !(report && !report.valid) && (
          <Alert type="error" showIcon title={error} />
        )}
      </Space>
    </Modal>
  );
}
