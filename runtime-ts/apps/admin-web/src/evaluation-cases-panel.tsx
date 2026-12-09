import type {
  EvaluationCasesUpdate,
  EvaluationRedesignAssertion,
  EvaluationRedesignResponse,
  EvaluationSuiteDetail,
} from "@hoox/protocol";
import { evaluationCaseFileLimits } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  Tooltip,
} from "antd";
import { Fragment, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  assertionKindLabels,
  caseFileIssueCodeLabels,
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  isAttachmentsConfirmConflict,
  isAuthDenied,
  isContentVersionConflict,
  isInvalidCaseFileError,
  summarizeAssertion,
  triggerBlobDownload,
  useProtectedDownloadGuard,
} from "./evaluation-redesign-session.js";
import { EvaluationRedesignThreadImportModal } from "./evaluation-redesign-thread-import-modal.js";

type CasesPageData = EvaluationRedesignResponse<"listCases">["data"];
type VisibleCaseItem = Extract<CasesPageData, { readonly contentAccess: true }>["items"][number];
type UpdateOperation = EvaluationCasesUpdate["operations"][number];
type AttachmentWriteItem = Extract<
  UpdateOperation,
  { readonly op: "update" }
>["changes"]["attachments"];

interface CaseDraft {
  readonly name: string;
  readonly inputText: string;
  readonly assertions: readonly EvaluationRedesignAssertion[];
  readonly attachments: VisibleCaseItem["content"]["attachments"];
}

interface AddedCaseDraft {
  readonly tempId: string;
  readonly name: string;
  readonly inputText: string;
  readonly assertions: readonly EvaluationRedesignAssertion[];
}

const FORBIDDEN_ARG_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function parseExpectedArgsJson(
  raw: string,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly message: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "expectedArgs 必须是合法 JSON 对象" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, message: "expectedArgs 必须是非空 JSON 对象" };
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) return { ok: false, message: "expectedArgs 至少包含一个键" };
  if (entries.length > 32) return { ok: false, message: "expectedArgs 最多允许 32 个顶层键" };
  for (const [key] of entries) {
    if (FORBIDDEN_ARG_KEYS.has(key)) {
      return { ok: false, message: `expectedArgs 不允许包含保留键：${key}` };
    }
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

function serializeUpdateAttachments(
  attachments: VisibleCaseItem["content"]["attachments"],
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

function assertionTagKey(
  prefix: string,
  assertions: readonly EvaluationRedesignAssertion[],
  target: EvaluationRedesignAssertion,
): string {
  const position = assertions.indexOf(target);
  const sameBefore = assertions
    .slice(0, position)
    .filter((item) => item.kind === target.kind).length;
  return `${prefix}-${target.kind}-${sameBefore}`;
}

function defaultAssertionForKind(
  kind: EvaluationRedesignAssertion["kind"],
): EvaluationRedesignAssertion {
  switch (kind) {
    case "text_contains":
      return { kind, value: "" };
    case "text_regex":
      return { kind, pattern: "" };
    case "tool_called":
      return { kind, toolName: "" };
    case "tool_called_args":
      return { kind, toolName: "", expectedArgs: { key: "value" } };
    case "artifact_exists":
      return { kind };
    case "model_score":
      return { kind, minimumScore: 0.8 };
  }
}

export interface EvaluationCasesPanelProps {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly suite: EvaluationSuiteDetail;
  readonly hadContentAccess: boolean;
  readonly onAccessRevoked: () => void;
  readonly onSuiteMutated: () => Promise<void>;
}

export function EvaluationCasesPanel({
  api,
  session,
  sessionToken,
  suite,
  hadContentAccess,
  onAccessRevoked,
  onSuiteMutated,
}: EvaluationCasesPanelProps) {
  const queryClient = useQueryClient();
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([undefined]);
  const [pinnedVersion, setPinnedVersion] = useState<number | undefined>(undefined);
  const [searchFilter, setSearchFilter] = useState("");
  const [expandedRowId, setExpandedRowId] = useState<string>();
  const [draftUpdates, setDraftUpdates] = useState<Record<string, CaseDraft>>({});
  const [addedDrafts, setAddedDrafts] = useState<readonly AddedCaseDraft[]>([]);
  const [retiredIds, setRetiredIds] = useState<ReadonlySet<string>>(new Set());
  const [expectedVersion, setExpectedVersion] = useState(suite.contentVersion);
  const [versionConflict, setVersionConflict] = useState<{
    readonly currentContentVersion: number;
  }>();
  const [argsErrors, setArgsErrors] = useState<Record<string, string>>({});
  const [rawArgsText, setRawArgsText] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string>();
  const [errorMessage, setErrorMessage] = useState<string>();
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

  // 没有未提交改动且未发生版本冲突时，自动同步最新内容版本。
  const dirtyCount = Object.keys(draftUpdates).length + addedDrafts.length + retiredIds.size;

  useEffect(() => {
    if (casesData && dirtyCount === 0 && versionConflict === undefined) {
      setExpectedVersion(casesData.contentVersion);
    }
  }, [casesData, dirtyCount, versionConflict]);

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
      setDraftUpdates({});
      setAddedDrafts([]);
      setRetiredIds(new Set());
      onAccessRevoked();
    }
  }, [authRejected, abortAll, onAccessRevoked]);

  const saveMutation = useMutation({
    gcTime: 0,
    mutationKey: evaluationRedesignKey(session, "update-cases", suite.suiteId),
    mutationFn: (payload: EvaluationCasesUpdate) => api.updateCases(suite.suiteId, payload),
    onSuccess: async (result) => {
      setDraftUpdates({});
      setAddedDrafts([]);
      setRetiredIds(new Set());
      setArgsErrors({});
      setRawArgsText({});
      setVersionConflict(undefined);
      setErrorMessage(undefined);
      setPinnedVersion(undefined);
      setExpectedVersion(result.contentVersion);
      setNotice(
        `已保存 ${result.changedCaseIds.length} 项用例变更，当前内容版本 v${result.contentVersion}。`,
      );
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
      setErrorMessage(caught instanceof Error ? caught.message : "保存用例变更失败，请重试。");
    },
  });

  function getEditableRow(item: VisibleCaseItem): CaseDraft {
    return (
      draftUpdates[item.caseId] ?? {
        name: item.name,
        inputText: item.content.inputText,
        assertions: item.content.assertions,
        attachments: item.content.attachments,
      }
    );
  }

  function updateExistingCase(item: VisibleCaseItem, updater: (draft: CaseDraft) => CaseDraft) {
    setDraftUpdates((prev) => ({
      ...prev,
      [item.caseId]: updater(getEditableRow(item)),
    }));
  }

  function toggleRetire(caseId: string) {
    setRetiredIds((prev) => {
      const next = new Set(prev);
      if (next.has(caseId)) next.delete(caseId);
      else next.add(caseId);
      return next;
    });
  }

  function addNewRow() {
    const tempId = `new_${crypto.randomUUID().slice(0, 8)}`;
    setAddedDrafts((prev) => [
      ...prev,
      {
        tempId,
        name: "新用例",
        inputText: "",
        assertions: [{ kind: "text_contains", value: "" }],
      },
    ]);
    setExpandedRowId(tempId);
  }

  function submitChanges() {
    if (Object.keys(argsErrors).length > 0) {
      setErrorMessage("请先修正 tool_called_args 断言中的 JSON 参数格式错误。");
      return;
    }
    const operations: UpdateOperation[] = [];
    for (const added of addedDrafts) {
      if (!added.name.trim()) {
        setErrorMessage("新增用例名称不能为空。");
        return;
      }
      operations.push({
        op: "add",
        value: {
          name: added.name.trim(),
          inputText: added.inputText,
          assertions: [...added.assertions],
          attachments: [],
        },
      });
    }
    for (const [caseId, draft] of Object.entries(draftUpdates)) {
      if (retiredIds.has(caseId)) continue;
      if (!draft.name.trim()) {
        setErrorMessage("用例名称不能为空。");
        return;
      }
      operations.push({
        op: "update",
        caseId,
        changes: {
          name: draft.name.trim(),
          inputText: draft.inputText,
          assertions: [...draft.assertions],
          attachments: serializeUpdateAttachments(draft.attachments),
        },
      });
    }
    for (const caseId of retiredIds) {
      operations.push({ op: "retire", caseId });
    }
    if (operations.length === 0) return;
    setErrorMessage(undefined);
    saveMutation.mutate({
      expectedContentVersion: expectedVersion,
      operations,
    });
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
      setNotice(
        `已拉取最新版本 v${fresh.contentVersion}，您未提交的 ${dirtyCount} 项编辑已保留，请核对后重新保存。`,
      );
      await onSuiteMutated();
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      setErrorMessage(caught instanceof Error ? caught.message : "刷新最新版本失败");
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
        setErrorMessage(caught instanceof Error ? caught.message : "下载受保护附件失败");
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
            `已导出 v${exported.contentVersion} 用例（${format.toUpperCase()}）${
              exported.nextCursor ? "，大套件仅导出当前分片" : ""
            }。`,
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
        setErrorMessage(`${caught.message} 请刷新后再导出。`);
        return;
      }
      setErrorMessage(caught instanceof Error ? caught.message : "导出用例失败");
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

  function renderAssertionEditor(
    rowKey: string,
    assertions: readonly EvaluationRedesignAssertion[],
    onChange: (next: readonly EvaluationRedesignAssertion[]) => void,
  ) {
    return (
      <div className="eval-inline-assertions">
        <Space orientation="vertical" style={{ width: "100%" }} size={8}>
          {assertions.map((assertion, idx) => {
            const fieldKey = `${rowKey}:${idx}`;
            const rawText =
              rawArgsText[fieldKey] ??
              (assertion.kind === "tool_called_args"
                ? JSON.stringify(assertion.expectedArgs, null, 2)
                : "");
            return (
              <div key={fieldKey} className="eval-assertion-editor-row">
                <Select
                  aria-label="断言类型"
                  style={{ width: 150 }}
                  value={assertion.kind}
                  options={(
                    Object.keys(assertionKindLabels) as EvaluationRedesignAssertion["kind"][]
                  ).map((kind) => ({
                    value: kind,
                    label: assertionKindLabels[kind],
                  }))}
                  onChange={(kind) => {
                    setArgsErrors((prev) => {
                      const next = { ...prev };
                      delete next[fieldKey];
                      return next;
                    });
                    setRawArgsText((prev) => {
                      const next = { ...prev };
                      delete next[fieldKey];
                      return next;
                    });
                    onChange(
                      assertions.map((entry, entryIdx) =>
                        entryIdx === idx ? defaultAssertionForKind(kind) : entry,
                      ),
                    );
                  }}
                />
                {assertion.kind === "text_contains" && (
                  <Input
                    aria-label="断言值"
                    placeholder="期望回复包含的文本"
                    value={assertion.value}
                    onChange={(event) =>
                      onChange(
                        assertions.map((entry, entryIdx) =>
                          entryIdx === idx
                            ? { kind: "text_contains", value: event.target.value }
                            : entry,
                        ),
                      )
                    }
                  />
                )}
                {assertion.kind === "text_regex" && (
                  <Input
                    aria-label="断言值"
                    placeholder="正则表达式"
                    value={assertion.pattern}
                    onChange={(event) =>
                      onChange(
                        assertions.map((entry, entryIdx) =>
                          entryIdx === idx
                            ? { kind: "text_regex", pattern: event.target.value }
                            : entry,
                        ),
                      )
                    }
                  />
                )}
                {assertion.kind === "tool_called" && (
                  <Input
                    aria-label="断言值"
                    placeholder="工具名称"
                    value={assertion.toolName}
                    onChange={(event) =>
                      onChange(
                        assertions.map((entry, entryIdx) =>
                          entryIdx === idx
                            ? { kind: "tool_called", toolName: event.target.value }
                            : entry,
                        ),
                      )
                    }
                  />
                )}
                {assertion.kind === "tool_called_args" && (
                  <div className="eval-tool-args-fields">
                    <Input
                      aria-label="工具名称"
                      placeholder="工具名称（精确匹配）"
                      value={assertion.toolName}
                      onChange={(event) =>
                        onChange(
                          assertions.map((entry, entryIdx) =>
                            entryIdx === idx
                              ? { ...assertion, toolName: event.target.value }
                              : entry,
                          ),
                        )
                      }
                    />
                    <Input.TextArea
                      aria-label="工具期望参数 JSON"
                      placeholder='{"order_id": 123, "amount": 50}'
                      autoSize={{ minRows: 2, maxRows: 5 }}
                      className="eval-mono"
                      status={argsErrors[fieldKey] ? "error" : ""}
                      value={rawText}
                      onChange={(event) => {
                        const text = event.target.value;
                        setRawArgsText((prev) => ({ ...prev, [fieldKey]: text }));
                        const parsed = parseExpectedArgsJson(text);
                        if (!parsed.ok) {
                          setArgsErrors((prev) => ({ ...prev, [fieldKey]: parsed.message }));
                          return;
                        }
                        setArgsErrors((prev) => {
                          const next = { ...prev };
                          delete next[fieldKey];
                          return next;
                        });
                        onChange(
                          assertions.map((entry, entryIdx) =>
                            entryIdx === idx ? { ...assertion, expectedArgs: parsed.value } : entry,
                          ),
                        );
                      }}
                    />
                    {argsErrors[fieldKey] && (
                      <Typography.Text type="danger" style={{ fontSize: 12 }}>
                        {argsErrors[fieldKey]}
                      </Typography.Text>
                    )}
                  </div>
                )}
                {assertion.kind === "artifact_exists" && (
                  <Input
                    aria-label="断言值"
                    placeholder="Artifact 名称（可选）"
                    value={assertion.name ?? ""}
                    onChange={(event) =>
                      onChange(
                        assertions.map((entry, entryIdx) =>
                          entryIdx === idx
                            ? event.target.value
                              ? { kind: "artifact_exists", name: event.target.value }
                              : { kind: "artifact_exists" }
                            : entry,
                        ),
                      )
                    }
                  />
                )}
                {assertion.kind === "model_score" && (
                  <InputNumber
                    aria-label="最低模型评分"
                    min={0}
                    max={1}
                    step={0.05}
                    value={assertion.minimumScore}
                    onChange={(value) =>
                      onChange(
                        assertions.map((entry, entryIdx) =>
                          entryIdx === idx
                            ? { kind: "model_score", minimumScore: value ?? 0 }
                            : entry,
                        ),
                      )
                    }
                  />
                )}
                <Button
                  size="small"
                  danger
                  type="text"
                  onClick={() => onChange(assertions.filter((_item, entryIdx) => entryIdx !== idx))}
                >
                  移除断言
                </Button>
              </div>
            );
          })}
          <Button
            size="small"
            onClick={() => onChange([...assertions, { kind: "text_contains", value: "" }])}
          >
            + 添加断言
          </Button>
        </Space>
      </div>
    );
  }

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

      {versionConflict && (
        <Alert
          type="warning"
          showIcon
          title={`版本冲突：评测集已更新至 v${versionConflict.currentContentVersion}`}
          description="您未提交的表格编辑已保留，不会自动覆盖服务端新版本。请先拉取最新版本核对，再重新保存。"
          action={
            <Button size="small" onClick={() => void refreshLatestAfterConflict()}>
              拉取最新版本并保留草稿
            </Button>
          }
        />
      )}

      {errorMessage && <Alert type="error" showIcon title={errorMessage} />}

      <section className="eval-redesign-panel" aria-label="用例表格编辑器">
        <div className="eval-redesign-toolbar">
          <Space wrap className="eval-redesign-toolbar-group">
            <Input
              aria-label="筛选本页用例"
              placeholder="筛选本页用例名称或输入"
              allowClear
              value={searchFilter}
              onChange={(event) => setSearchFilter(event.target.value)}
              style={{ width: 220 }}
            />
            {dirtyCount > 0 && (
              <>
                <Tag color="warning">未保存变更 {dirtyCount} 项</Tag>
                <Button loading={saveMutation.isPending} onClick={submitChanges}>
                  保存变更
                </Button>
                <Button
                  disabled={saveMutation.isPending}
                  onClick={() => {
                    setDraftUpdates({});
                    setAddedDrafts([]);
                    setRetiredIds(new Set());
                    setArgsErrors({});
                    setRawArgsText({});
                    setVersionConflict(undefined);
                    setErrorMessage(undefined);
                  }}
                >
                  放弃修改
                </Button>
              </>
            )}
          </Space>

          <Space wrap>
            {(canEdit || canExport) && (
              <details className="eval-case-transfers">
                <summary>导入与导出</summary>
                <Space wrap>
                  {canEdit && (
                    <>
                      <Tooltip
                        trigger={["hover", "focus"]}
                        title={
                          canImportFromThread
                            ? undefined
                            : importAccessQuery.isError
                              ? "正文访问权限校验失败，已禁用从真实对话导入。"
                              : importAccessQuery.isPending
                                ? "正在确认真实对话导入权限…"
                                : "当前账号无真实对话导入权限，已禁用「从真实对话导入」。"
                        }
                      >
                        <span
                          role={canImportFromThread ? undefined : "group"}
                          tabIndex={canImportFromThread ? undefined : 0}
                          aria-label={canImportFromThread ? undefined : "真实对话导入权限说明"}
                        >
                          <Button
                            disabled={!canImportFromThread}
                            onClick={() => setThreadImportOpen(true)}
                          >
                            从真实对话导入
                          </Button>
                        </span>
                      </Tooltip>
                      <Button onClick={() => setFileImportOpen(true)}>导入 CSV / JSONL</Button>
                    </>
                  )}
                  {canExport && (
                    <>
                      <Button loading={exporting} onClick={() => void handleExport("jsonl")}>
                        导出 JSONL
                      </Button>
                      <Button loading={exporting} onClick={() => void handleExport("csv")}>
                        导出 CSV
                      </Button>
                    </>
                  )}
                </Space>
              </details>
            )}
            {canEdit && (
              <Button type="default" onClick={addNewRow}>
                + 新增用例
              </Button>
            )}
          </Space>
        </div>

        {casesQuery.isError && !authRejected ? (
          <div className="eval-redesign-state">
            <Alert
              type="error"
              showIcon
              title={casesQuery.error.message}
              action={
                isContentVersionConflict(casesQuery.error) ? (
                  <Button
                    onClick={() => {
                      setPinnedVersion(undefined);
                      setCursorHistory([undefined]);
                    }}
                  >
                    刷新到最新版本
                  </Button>
                ) : (
                  <Button onClick={() => void casesQuery.refetch()}>重试</Button>
                )
              }
            />
          </div>
        ) : !casesData ? (
          <div className="eval-redesign-state">
            <Spin aria-label="正在加载用例列表" />
          </div>
        ) : visibleItems.length === 0 && addedDrafts.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description="暂无用例" />
          </div>
        ) : (
          <div className="eval-redesign-table-wrap">
            <table className="admin-table eval-redesign-table">
              <thead>
                <tr>
                  <th style={{ width: 220 }}>用例名称</th>
                  <th style={{ minWidth: 260 }}>用户输入</th>
                  <th style={{ width: 200 }}>附件与来源</th>
                  <th style={{ minWidth: 220 }}>断言</th>
                  <th style={{ width: 150, textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {addedDrafts.map((added) => {
                  const isExpanded = expandedRowId === added.tempId;
                  return (
                    <Fragment key={added.tempId}>
                      <tr className="eval-row-added">
                        <td>
                          <Input
                            aria-label="新增用例名称"
                            value={added.name}
                            onChange={(event) =>
                              setAddedDrafts((prev) =>
                                prev.map((entry) =>
                                  entry.tempId === added.tempId
                                    ? { ...entry, name: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                          />
                          <Tag style={{ marginTop: 4 }}>待新增</Tag>
                        </td>
                        <td>
                          <Input.TextArea
                            aria-label="新增用例用户输入"
                            autoSize={{ minRows: 2, maxRows: 4 }}
                            value={added.inputText}
                            onChange={(event) =>
                              setAddedDrafts((prev) =>
                                prev.map((entry) =>
                                  entry.tempId === added.tempId
                                    ? { ...entry, inputText: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                          />
                        </td>
                        <td>
                          <Typography.Text type="secondary">手工用例</Typography.Text>
                        </td>
                        <td>
                          <Space wrap size={4}>
                            {added.assertions.length === 0 ? (
                              <Typography.Text type="secondary">无断言</Typography.Text>
                            ) : (
                              added.assertions.map((a) => (
                                <Tag key={assertionTagKey(added.tempId, added.assertions, a)}>
                                  {summarizeAssertion(a)}
                                </Tag>
                              ))
                            )}
                          </Space>
                        </td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <Space size={4}>
                            <Button
                              size="small"
                              onClick={() =>
                                setExpandedRowId((prev) =>
                                  prev === added.tempId ? undefined : added.tempId,
                                )
                              }
                            >
                              {isExpanded ? "收起断言" : "编辑断言"}
                            </Button>
                            <Button
                              size="small"
                              danger
                              type="text"
                              onClick={() =>
                                setAddedDrafts((prev) =>
                                  prev.filter((entry) => entry.tempId !== added.tempId),
                                )
                              }
                            >
                              移除
                            </Button>
                          </Space>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={5} className="eval-row-expanded-cell">
                            {renderAssertionEditor(added.tempId, added.assertions, (next) =>
                              setAddedDrafts((prev) =>
                                prev.map((entry) =>
                                  entry.tempId === added.tempId
                                    ? { ...entry, assertions: next }
                                    : entry,
                                ),
                              ),
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}

                {visibleItems.map((item) => {
                  const isRetired = retiredIds.has(item.caseId);
                  if (!casesData.contentAccess || !("content" in item)) {
                    return (
                      <tr key={item.caseId}>
                        <td>
                          <strong>{item.name}</strong>
                          <div className="eval-redesign-muted-line eval-mono">{item.caseId}</div>
                        </td>
                        <td colSpan={3}>
                          <Typography.Text type="secondary">
                            无正文访问权限，用户输入、附件与断言内容已隐藏
                          </Typography.Text>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <Tag>脱敏只读</Tag>
                        </td>
                      </tr>
                    );
                  }

                  const draft = getEditableRow(item);
                  const isExpanded = expandedRowId === item.caseId;
                  const isModified = draftUpdates[item.caseId] !== undefined;

                  return (
                    <Fragment key={item.caseId}>
                      <tr
                        className={
                          isRetired ? "eval-row-retired" : isModified ? "eval-row-dirty" : undefined
                        }
                      >
                        <td>
                          {canEdit && !isRetired ? (
                            <Input
                              aria-label={`用例名称 ${item.caseId}`}
                              value={draft.name}
                              onChange={(event) =>
                                updateExistingCase(item, (prev) => ({
                                  ...prev,
                                  name: event.target.value,
                                }))
                              }
                            />
                          ) : (
                            <strong>{draft.name}</strong>
                          )}
                          <div className="eval-redesign-muted-line eval-mono">
                            {item.caseId}
                            {isRetired && (
                              <Tag color="error" style={{ marginLeft: 6 }}>
                                待移除
                              </Tag>
                            )}
                            {!isRetired && isModified && (
                              <Tag color="warning" style={{ marginLeft: 6 }}>
                                已修改
                              </Tag>
                            )}
                          </div>
                        </td>
                        <td>
                          {canEdit && !isRetired ? (
                            <Input.TextArea
                              aria-label={`用户输入 ${item.caseId}`}
                              autoSize={{ minRows: 2, maxRows: 4 }}
                              value={draft.inputText}
                              onChange={(event) =>
                                updateExistingCase(item, (prev) => ({
                                  ...prev,
                                  inputText: event.target.value,
                                }))
                              }
                            />
                          ) : (
                            <Typography.Paragraph style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                              {draft.inputText}
                            </Typography.Paragraph>
                          )}
                        </td>
                        <td>
                          <Space orientation="vertical" size={4}>
                            {item.content.source && (
                              <Tag>
                                来源 {item.content.source.origin} · {item.content.source.runId}
                              </Tag>
                            )}
                            {draft.attachments.length === 0 ? (
                              <Typography.Text type="secondary">无附件</Typography.Text>
                            ) : (
                              draft.attachments.map((att, attIdx) => (
                                <Space
                                  key={
                                    att.kind === "protected_copy"
                                      ? att.copyId
                                      : att.kind === "resource"
                                        ? `${att.resourceId}:${att.versionId}`
                                        : att.artifactId
                                  }
                                  wrap
                                  size={4}
                                >
                                  <Tag>
                                    {att.kind === "protected_copy"
                                      ? `${att.name}（受保护副本 · ${att.sizeBytes} B）`
                                      : att.kind === "resource"
                                        ? `Resource ${att.resourceId}`
                                        : `Artifact ${att.artifactId}`}
                                  </Tag>
                                  {att.kind === "protected_copy" && (
                                    <Button
                                      size="small"
                                      onClick={() =>
                                        void handleDownloadAttachment(
                                          item.caseId,
                                          att.copyId,
                                          att.name,
                                        )
                                      }
                                    >
                                      下载受保护副本
                                    </Button>
                                  )}
                                  {canEdit && !isRetired && (
                                    <Button
                                      size="small"
                                      type="text"
                                      danger
                                      onClick={() =>
                                        updateExistingCase(item, (prev) => ({
                                          ...prev,
                                          attachments: prev.attachments.filter(
                                            (_entry, entryIdx) => entryIdx !== attIdx,
                                          ),
                                        }))
                                      }
                                    >
                                      移除
                                    </Button>
                                  )}
                                </Space>
                              ))
                            )}
                          </Space>
                        </td>
                        <td>
                          <Space wrap size={4}>
                            {draft.assertions.length === 0 ? (
                              <Typography.Text type="secondary">无断言</Typography.Text>
                            ) : (
                              draft.assertions.map((a) => (
                                <Tag key={assertionTagKey(item.caseId, draft.assertions, a)}>
                                  {summarizeAssertion(a)}
                                </Tag>
                              ))
                            )}
                          </Space>
                        </td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          {canEdit && (
                            <Space size={4}>
                              {!isRetired && (
                                <Button
                                  size="small"
                                  onClick={() =>
                                    setExpandedRowId((prev) =>
                                      prev === item.caseId ? undefined : item.caseId,
                                    )
                                  }
                                >
                                  {isExpanded ? "收起断言" : "编辑断言"}
                                </Button>
                              )}
                              <Button
                                size="small"
                                danger={!isRetired}
                                type="text"
                                onClick={() => toggleRetire(item.caseId)}
                              >
                                {isRetired ? "恢复" : "移除"}
                              </Button>
                            </Space>
                          )}
                        </td>
                      </tr>
                      {isExpanded && canEdit && !isRetired && (
                        <tr>
                          <td colSpan={5} className="eval-row-expanded-cell">
                            {renderAssertionEditor(item.caseId, draft.assertions, (next) =>
                              updateExistingCase(item, (prev) => ({ ...prev, assertions: next })),
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(cursorHistory.length > 1 || casesData?.nextCursor) && (
          <div className="eval-redesign-footer">
            <Button
              disabled={cursorHistory.length <= 1 || casesQuery.isFetching || dirtyCount > 0}
              onClick={() => {
                setCursorHistory((prev) => {
                  const next = prev.slice(0, -1);
                  if (next.length <= 1) setPinnedVersion(undefined);
                  return next;
                });
              }}
            >
              上一页
            </Button>
            <Button
              disabled={!casesData?.nextCursor || casesQuery.isFetching || dirtyCount > 0}
              onClick={() => {
                if (!casesData?.nextCursor) return;
                if (pinnedVersion === undefined) setPinnedVersion(casesData.contentVersion);
                setCursorHistory((prev) => [...prev, casesData.nextCursor]);
              }}
            >
              下一页
            </Button>
          </div>
        )}
      </section>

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
            `已导入用例「${result.testCase.name}」（审计 ID：${result.auditId}），当前版本 v${result.contentVersion}。`,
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
            setNotice(`批量导入成功：新增 ${count} 条用例，当前版本 v${contentVersion}。`);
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
          title="确认仅导出文本与断言"
          okText="确认导出（省略附件）"
          cancelText="取消"
          confirmLoading={exporting}
          onCancel={() => {
            if (!exporting) setExportConfirm(undefined);
          }}
          onOk={() => void handleExport(exportConfirm.format, true)}
        >
          <Alert
            type="warning"
            showIcon
            title={`导出范围内有 ${exportConfirm.affectedCaseCount} 条用例包含附件`}
            description="批量文件导出仅包含用例名称、用户输入文本与断言定义，不包含来源审计、附件引用或附件字节，导出内容将不完整。请确认是否继续导出。"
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
  const [format, setFormat] = useState<"jsonl" | "csv">("jsonl");
  const [content, setContent] = useState("");
  const [version, setVersion] = useState(expectedContentVersion);
  const [report, setReport] = useState<{
    readonly valid: boolean;
    readonly rowCount: number;
    readonly issues: readonly {
      readonly row: number;
      readonly field: "row" | "name" | "inputText" | "assertions";
      readonly code:
        | "INVALID_HEADER"
        | "INVALID_ROW"
        | "INVALID_JSON"
        | "INVALID_FIELD"
        | "LIMIT_EXCEEDED";
    }[];
    readonly hasMoreIssues: boolean;
  }>();
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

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
        setError(caught.message);
        return;
      }
      setError(caught instanceof Error ? caught.message : "校验导入文件失败");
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
        setError(caught.message);
        return;
      }
      if (isInvalidCaseFileError(caught)) {
        setReport(caught.details.report);
      }
      setError(caught instanceof Error ? caught.message : "提交导入文件失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title="批量导入 CSV / JSONL 用例"
      width={720}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={busy} onClick={onClose}>
          取消
        </Button>,
        <Button
          key="validate"
          loading={busy}
          disabled={!content.trim()}
          onClick={() => void validateFile()}
        >
          校验文件
        </Button>,
        <Button
          key="commit"
          type="primary"
          loading={busy}
          disabled={!report?.valid}
          onClick={() => void commitFile()}
        >
          确认追加导入
        </Button>,
      ]}
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={12}>
        <Segmented
          aria-label="导入文件格式"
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
          单次最多 {evaluationCaseFileLimits.maxRows} 条、
          {Math.round(evaluationCaseFileLimits.maxBytes / (1024 * 1024))}{" "}
          MiB，仅追加不含来源与附件的文本和断言。
          {format === "csv"
            ? " CSV 表头必须为 name_json,input_text_json,assertions_json。"
            : " JSONL 每行包含 {name, inputText, assertions}。"}
        </Typography.Text>
        <label className="eval-field">
          <span>选择本地文件（UTF-8）</span>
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
          aria-label="批量导入文件内容"
          rows={10}
          className="eval-mono"
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            setReport(undefined);
            setError(undefined);
          }}
          placeholder={
            format === "csv"
              ? 'name_json,input_text_json,assertions_json\n"退款校验","请退订单 123","[{""kind"":""tool_called"",""toolName"":""refund""}]"'
              : '{"name":"退款校验","inputText":"请退订单 123","assertions":[{"kind":"tool_called","toolName":"refund"}]}'
          }
        />
        {report && (
          <Alert
            type={report.valid ? "success" : "error"}
            showIcon
            title={
              report.valid
                ? `校验通过：共 ${report.rowCount} 条有效用例，可确认导入。`
                : `校验未通过：共发现 ${report.issues.length} 项错误${report.hasMoreIssues ? "（仅展示前 100 项）" : ""}`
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
                        第 {issue.row} 行 · 字段 <code className="eval-mono">{issue.field}</code> ·{" "}
                        {caseFileIssueCodeLabels[issue.code] ?? issue.code}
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
            title={`版本冲突：评测集已更新至 v${conflictVersion}`}
            action={
              <Button
                size="small"
                onClick={() => {
                  setVersion(conflictVersion);
                  setConflictVersion(undefined);
                  setError(undefined);
                }}
              >
                同步最新版本 v{conflictVersion}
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
