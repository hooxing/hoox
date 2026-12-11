import { runOriginLabel, runStatusLabel } from "./run-explorer.js";
import { Identifier } from "./identifier.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { legacy, zh, useAdminCopy } from "./i18n/copy.js";
import type {
  EvaluationRedesignAssertion,
  EvaluationRedesignRequest,
  EvaluationRedesignResponse,
} from "@hoox/protocol";
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Input,
  Modal,
  Select,
  Space,
  Steps,
  Switch,
  Tag,
  Typography,
} from "antd";
import { useCallback, useEffect, useState } from "react";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { isAuthDenied, isContentVersionConflict } from "./evaluation-redesign-session.js";

type SourceRunItem = EvaluationRedesignResponse<"searchImportSources">["data"]["items"][number];
type SourceTurnItem = EvaluationRedesignResponse<"listImportTurns">["data"]["items"][number];
type ImportPreview = EvaluationRedesignResponse<"previewImportSource">["data"];
type ImportedCaseResult = EvaluationRedesignResponse<"importSourceCase">["data"];

interface FilterState {
  tenantId: string;
  threadId: string;
  agentDefinitionId: string;
  origin: "" | "normal" | "api";
  status: "" | "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  search: string;
}

const initialFilters: FilterState = {
  tenantId: "",
  threadId: "",
  agentDefinitionId: "",
  origin: "",
  status: "",
  search: "",
};

const DEFAULT_IMPORTED_CASE_NAME = legacy("useRealDialogueImportExample");

export function EvaluationRedesignThreadImportModal({
  open,
  suiteId,
  suiteName,
  expectedContentVersion,
  api,
  onClose,
  onAccessRevoked,
  onImported,
}: {
  readonly open: boolean;
  readonly suiteId: string;
  readonly suiteName: string;
  readonly expectedContentVersion: number;
  readonly api: EvaluationRedesignApiContract;
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onImported: (result: ImportedCaseResult) => Promise<void> | void;
}) {
  const { t } = useAdminCopy();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [filters, setFilters] = useState<FilterState>(initialFilters);
  const [runs, setRuns] = useState<readonly SourceRunItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [turns, setTurns] = useState<readonly SourceTurnItem[]>([]);
  const [selectedThread, setSelectedThread] = useState<{
    readonly tenantId: string;
    readonly threadId: string;
    readonly threadTitle: string | null;
  }>();
  const [textOnly, setTextOnly] = useState(false);
  const [preview, setPreview] = useState<ImportPreview>();
  const [includeAssistantReply, setIncludeAssistantReply] = useState(false);
  const [referenceContains, setReferenceContains] = useState("");
  const [caseName, setCaseName] = useState(DEFAULT_IMPORTED_CASE_NAME);
  const [versionToSubmit, setVersionToSubmit] = useState(expectedContentVersion);
  const [conflictVersion, setConflictVersion] = useState<number>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useAdminNotice();

  useEffect(() => {
    setVersionToSubmit(expectedContentVersion);
  }, [expectedContentVersion]);

  const runSearch = useCallback(
    async (activeFilters: FilterState, appendCursor?: string) => {
      setLoading(true);
      setError(undefined);
      try {
        const query: EvaluationRedesignRequest<"searchImportSources">["body"] = {
          limit: 20,
          ...(activeFilters.tenantId.trim() ? { tenantId: activeFilters.tenantId.trim() } : {}),
          ...(activeFilters.threadId.trim() ? { threadId: activeFilters.threadId.trim() } : {}),
          ...(activeFilters.agentDefinitionId.trim()
            ? { agentDefinitionId: activeFilters.agentDefinitionId.trim() }
            : {}),
          ...(activeFilters.origin ? { origin: activeFilters.origin } : {}),
          ...(activeFilters.status ? { status: activeFilters.status } : {}),
          ...(activeFilters.search.trim() ? { search: activeFilters.search.trim() } : {}),
          ...(appendCursor ? { cursor: appendCursor } : {}),
        };
        const page = await api.searchImportSources(query);
        setRuns((current) => (appendCursor ? [...current, ...page.items] : [...page.items]));
        setNextCursor(page.nextCursor);
      } catch (caught) {
        if (isAuthDenied(caught)) {
          onAccessRevoked();
          return;
        }
        setError(errorNotice(caught, adminNotice("failedToRetrieveTrueConversation")));
      } finally {
        setLoading(false);
      }
    },
    [api, onAccessRevoked, setError],
  );

  useEffect(() => {
    if (!open) {
      setStep(0);
      setFilters(initialFilters);
      setRuns([]);
      setNextCursor(undefined);
      setTurns([]);
      setSelectedThread(undefined);
      setPreview(undefined);
      setIncludeAssistantReply(false);
      setReferenceContains("");
      setCaseName(DEFAULT_IMPORTED_CASE_NAME);
      setConflictVersion(undefined);
      setError(undefined);
      return;
    }
    setStep(0);
    setFilters(initialFilters);
    setTurns([]);
    setSelectedThread(undefined);
    setPreview(undefined);
    setIncludeAssistantReply(false);
    setReferenceContains("");
    setCaseName(DEFAULT_IMPORTED_CASE_NAME);
    setConflictVersion(undefined);
    setVersionToSubmit(expectedContentVersion);
    void runSearch(initialFilters);
  }, [open, expectedContentVersion, runSearch, setError]);

  async function selectThread(run: SourceRunItem) {
    setLoading(true);
    setError(undefined);
    try {
      const result = await api.listImportTurns(run.tenantId, run.threadId);
      setSelectedThread({
        tenantId: run.tenantId,
        threadId: run.threadId,
        threadTitle: run.threadTitle,
      });
      setTurns(result.items);
      setStep(1);
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      setError(errorNotice(caught, adminNotice("couldNotReadDialogueRotation")));
    } finally {
      setLoading(false);
    }
  }

  async function loadPreview(tenantId: string, runId: string, withReply: boolean) {
    setLoading(true);
    setError(undefined);
    try {
      const data = await api.previewImportSource({
        tenantId,
        runId,
        includeAssistantReply: withReply,
        ...(textOnly ? { textOnly: true } : {}),
      });
      setPreview(data);
      setIncludeAssistantReply(withReply);
      const firstSuggestion = data.suggestedAssertions.find(
        (item): item is Extract<EvaluationRedesignAssertion, { kind: "text_contains" }> =>
          item.kind === "text_contains",
      );
      setReferenceContains(withReply ? (firstSuggestion?.value ?? "") : "");
      // 默认名称固定为静态占位，绝不从用户输入、Thread 标题或 Run ID 派生。
      setCaseName((current) =>
        current.trim().length > 0 && step === 2 ? current : DEFAULT_IMPORTED_CASE_NAME,
      );
      setStep(2);
    } catch (caught) {
      if (isAuthDenied(caught)) {
        onAccessRevoked();
        return;
      }
      setError(errorNotice(caught, adminNotice("previewOfDialogueRoundsFailed")));
    } finally {
      setLoading(false);
    }
  }

  async function submitImport() {
    if (!preview) return;
    const trimmedRef = referenceContains.trim();
    const assertions: EvaluationRedesignAssertion[] =
      includeAssistantReply && trimmedRef.length > 0
        ? [{ kind: "text_contains", value: trimmedRef }]
        : [];
    setLoading(true);
    setError(undefined);
    setConflictVersion(undefined);
    try {
      const result = await api.importSourceCase(suiteId, {
        tenantId: preview.tenantId,
        runId: preview.runId,
        expectedContentVersion: versionToSubmit,
        ...(caseName.trim() ? { caseName: caseName.trim() } : {}),
        includeAssistantReply,
        ...(textOnly ? { textOnly: true } : {}),
        assertions,
      });
      await onImported(result);
      onClose();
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
      setError(errorNotice(caught, adminNotice("failedToImportEvaluationInstance")));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t("importEvaluationExamplesFromReal", suiteName)}
      width={900}
      footer={null}
      destroyOnHidden
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={14}>
        <Steps
          current={step}
          size="small"
          items={[
            { title: t("searchAndSelectSessions") },
            { title: t("selectingDialogueRounds") },
            { title: t("previewImport") },
          ]}
        />
        {conflictVersion !== undefined && (
          <Alert
            type="warning"
            showIcon
            title={t("versionConflictEvaluationSetUpdated", conflictVersion)}
            action={
              <Button
                size="small"
                onClick={() => {
                  setVersionToSubmit(conflictVersion);
                  setConflictVersion(undefined);
                  setError(undefined);
                }}
              >
                {t("retryWithTheLatestVersion", conflictVersion)}
              </Button>
            }
          />
        )}
        {error && conflictVersion === undefined && <Alert type="error" title={error} showIcon />}
        <Checkbox
          checked={textOnly}
          disabled={loading || step === 2}
          onChange={(event) => setTextOnly(event.target.checked)}
        >
          {t("importOnlyTextNoCopy")}
        </Checkbox>

        {step === 0 && (
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Alert type="info" showIcon title={t("onlyTheFormalSourceOf")} />
            <Space wrap>
              <Input
                placeholder={t("keywordsTitlesInputId")}
                aria-label={t("sourceKey")}
                value={filters.search}
                onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                style={{ width: 220 }}
              />
              <Input
                placeholder={t("spaceId")}
                aria-label={t("sourceSpaceId")}
                value={filters.tenantId}
                onChange={(e) => setFilters({ ...filters, tenantId: e.target.value })}
                style={{ width: 150 }}
              />
              <Input
                placeholder={t("sessionId")}
                aria-label={t("sourceSessionId")}
                value={filters.threadId}
                onChange={(e) => setFilters({ ...filters, threadId: e.target.value })}
                style={{ width: 160 }}
              />
              <Input
                placeholder="Agent ID"
                aria-label={t("sourceAgentId")}
                value={filters.agentDefinitionId}
                onChange={(e) => setFilters({ ...filters, agentDefinitionId: e.target.value })}
                style={{ width: 150 }}
              />
              <Select
                aria-label={t("sources")}
                value={filters.origin}
                onChange={(origin) => setFilters({ ...filters, origin })}
                style={{ width: 170 }}
                options={[
                  { value: "", label: t("allFormalNormalApi") },
                  { value: "normal", label: "normal" },
                  { value: "api", label: "api" },
                ]}
              />
              <Select
                aria-label={t("sourceStatus")}
                value={filters.status}
                onChange={(status) => setFilters({ ...filters, status })}
                style={{ width: 130 }}
                options={[
                  { value: "", label: t("allStatus") },
                  { value: "succeeded", label: "succeeded" },
                  { value: "failed", label: "failed" },
                  { value: "running", label: "running" },
                  { value: "waiting", label: "waiting" },
                  { value: "queued", label: "queued" },
                  { value: "cancelled", label: "cancelled" },
                ]}
              />
              <Button type="primary" loading={loading} onClick={() => void runSearch(filters)}>
                {t("searchForOfficialConversation")}
              </Button>
            </Space>

            {runs.length === 0 ? (
              <Typography.Text type="secondary">{t("formalSourceDialogueNotYet")}</Typography.Text>
            ) : (
              <Space orientation="vertical" style={{ width: "100%" }} size={8}>
                {runs.map((run) => (
                  <div key={`${run.tenantId}:${run.runId}`} className="eval-import-row">
                    <Space orientation="vertical" size={2} style={{ minWidth: 0, flex: 1 }}>
                      <Space wrap>
                        <Typography.Text strong>
                          {run.threadTitle || (t === zh ? run.threadId : t("unnamedConversation"))}
                        </Typography.Text>
                        <Tag>{t === zh ? run.origin : runOriginLabel(run.origin, t)}</Tag>
                        <Tag>{t === zh ? run.status : runStatusLabel(run.status, t)}</Tag>
                        <Typography.Text type="secondary" className="eval-mono">
                          {t === zh ? (
                            `${run.tenantId} · ${run.runId}`
                          ) : (
                            <Identifier value={run.runId} />
                          )}
                        </Typography.Text>
                      </Space>
                      <Typography.Text type="secondary" ellipsis>
                        {run.userInputPreview ?? t("noUserInputBody")}
                      </Typography.Text>
                    </Space>
                    <Space>
                      <Button size="small" onClick={() => void selectThread(run)}>
                        {t("selectSession")}
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        disabled={run.userInputPreview === null}
                        onClick={() => void loadPreview(run.tenantId, run.runId, false)}
                      >
                        {t("directPreview")}
                      </Button>
                    </Space>
                  </div>
                ))}
                {nextCursor && (
                  <Button loading={loading} onClick={() => void runSearch(filters, nextCursor)}>
                    {t("loadMore")}
                  </Button>
                )}
              </Space>
            )}
          </Space>
        )}

        {step === 1 && selectedThread && (
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Space style={{ justifyContent: "space-between", width: "100%" }}>
              <Typography.Text strong>
                {t(
                  "session",
                  selectedThread.threadTitle ||
                    (t === zh ? selectedThread.threadId : t("unnamedConversation")),
                  selectedThread.tenantId,
                  selectedThread.threadId,
                )}
              </Typography.Text>
              <Button size="small" onClick={() => setStep(0)}>
                {t("backSearch")}
              </Button>
            </Space>
            {turns.map((turn, index) => (
              <div key={turn.runId} className="eval-import-row">
                <Space orientation="vertical" size={2} style={{ minWidth: 0, flex: 1 }}>
                  <Space wrap>
                    <Tag color="blue">{t("wheel", index + 1)}</Tag>
                    <Tag>{turn.origin}</Tag>
                    <Tag>{turn.status}</Tag>
                    <Typography.Text type="secondary" className="eval-mono">
                      {t("attachment", turn.runId, turn.attachmentCount)}
                    </Typography.Text>
                  </Space>
                  <Typography.Text ellipsis>
                    {turn.userInputPreview ?? t("noUserInputIsAvailable")}
                  </Typography.Text>
                </Space>
                <Button
                  type="primary"
                  size="small"
                  disabled={turn.userInputPreview === null}
                  loading={loading}
                  onClick={() => void loadPreview(turn.tenantId, turn.runId, false)}
                >
                  {t("previewOfTheWheel")}
                </Button>
              </div>
            ))}
          </Space>
        )}

        {step === 2 && preview && (
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Space style={{ justifyContent: "space-between", width: "100%" }}>
              <Typography.Text strong>{t("importPreviewAuditId", preview.auditId)}</Typography.Text>
              <Button size="small" onClick={() => setStep(turns.length > 0 ? 1 : 0)}>
                {t("reSelectTheWheel")}
              </Button>
            </Space>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label={t("sourceSpace")}>
                <Identifier value={preview.tenantId} />
              </Descriptions.Item>
              <Descriptions.Item label={t("sources")}>{preview.origin}</Descriptions.Item>
              <Descriptions.Item label={t("sessionId")}>
                <Identifier value={preview.threadId} />
              </Descriptions.Item>
              <Descriptions.Item label={t("runId")}>
                <Identifier value={preview.runId} />
              </Descriptions.Item>
            </Descriptions>

            <div>
              <Typography.Text strong>{t("userEnterBodyImportAs")}</Typography.Text>
              <Input.TextArea
                aria-label={t("importInputPreview")}
                readOnly
                autoSize={{ minRows: 3, maxRows: 8 }}
                value={preview.inputText}
                style={{ marginTop: 6 }}
              />
            </div>

            <div>
              <Typography.Text strong>
                {t("quoteAttachmentImportedAndCopied", preview.attachments.length)}
              </Typography.Text>
              <div style={{ marginTop: 6 }}>
                {preview.attachments.length === 0 ? (
                  <Typography.Text type="secondary">{t("noReferenceAttachment")}</Typography.Text>
                ) : (
                  <Space wrap>
                    {preview.attachments.map((att) => (
                      <Tag key={`${att.resourceId}:${att.versionId}`}>
                        {att.name}（{att.mediaType}，{att.sizeBytes} B）
                      </Tag>
                    ))}
                  </Space>
                )}
              </div>
            </div>

            <Space align="center">
              <Switch
                aria-label={t("bringTheRoundBackAs")}
                checked={includeAssistantReply}
                loading={loading}
                onChange={(checked) => void loadPreview(preview.tenantId, preview.runId, checked)}
              />
              <Typography.Text>{t("bringTheHelperSResponse")}</Typography.Text>
            </Space>

            {includeAssistantReply && (
              <Space orientation="vertical" style={{ width: "100%" }} size={8}>
                <Typography.Text type="secondary">
                  {t("auxiliaryReplyToTheOriginal")}
                  {preview.assistantReply ? ` ${preview.assistantReply}` : t("theRoundHasNotYet")}
                </Typography.Text>
                <Input
                  aria-label={t("referenceToAssertedText")}
                  placeholder={t("selectedTextContainsToAssert")}
                  value={referenceContains}
                  onChange={(e) => setReferenceContains(e.target.value)}
                />
              </Space>
            )}

            <Space wrap style={{ width: "100%" }}>
              <Tag className="eval-mono">
                {t("targetEvaluationSetV", suiteName, versionToSubmit)}
              </Tag>
              <Input
                aria-label={t("importCaseName")}
                placeholder={t("enterTheCaseName")}
                value={caseName}
                onChange={(e) => setCaseName(e.target.value)}
                style={{ width: 260 }}
              />
              <Button type="primary" loading={loading} onClick={() => void submitImport()}>
                {t("confirmImport")}
              </Button>
            </Space>
          </Space>
        )}
      </Space>
    </Modal>
  );
}
