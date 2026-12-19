import type {
  EvaluationRedesignAssertion,
  EvaluationRedesignResponse,
  EvaluationSuiteSummary,
} from "@hoox/protocol";
import { Alert, Button, Checkbox, Input, Modal, Select, Space, Spin } from "antd";
import { useEffect, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { useAdminCopy } from "./i18n/copy.js";

type ImportPreview = EvaluationRedesignResponse<"previewImportSource">["data"];

export interface RunScreeningAddToSuiteModalProps {
  readonly open: boolean;
  readonly tenantId: string | undefined;
  readonly runId: string | undefined;
  readonly defaultCaseName?: string | undefined;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly onClose: () => void;
  readonly onOpenSuites?: (() => void) | undefined;
  readonly onImported?: ((suiteName: string, caseCount: number) => void) | undefined;
}

export function RunScreeningAddToSuiteModal({
  open,
  tenantId,
  runId,
  defaultCaseName,
  evaluationApi,
  onClose,
  onOpenSuites,
  onImported,
}: RunScreeningAddToSuiteModalProps) {
  const { t } = useAdminCopy();
  const [suites, setSuites] = useState<readonly EvaluationSuiteSummary[]>([]);
  const [suiteId, setSuiteId] = useState<string>();
  const [preview, setPreview] = useState<ImportPreview>();
  const [caseName, setCaseName] = useState("");
  const [includeReply, setIncludeReply] = useState(false);
  const [textOnly, setTextOnly] = useState(false);
  const [referenceContains, setReferenceContains] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !tenantId || !runId) return;
    let active = true;
    setLoading(true);
    setError(undefined);
    setIncludeReply(false);
    setTextOnly(false);
    setReferenceContains("");
    setCaseName(defaultCaseName?.trim() || t("importFromConversationTitle"));
    void Promise.all([
      evaluationApi.listSuites({ limit: 50 }),
      evaluationApi.previewImportSource({ tenantId, runId, includeAssistantReply: false }),
    ])
      .then(([suitePage, importPreview]) => {
        if (!active) return;
        const activeSuites = suitePage.items.filter((item) => item.status === "active");
        setSuites(activeSuites);
        setSuiteId(activeSuites[0]?.suiteId);
        setPreview(importPreview);
      })
      .catch((caught) => {
        if (active) setError(adminErrorMessage(caught, t));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [defaultCaseName, evaluationApi, open, runId, t, tenantId]);

  async function refreshPreview(nextIncludeReply: boolean, nextTextOnly: boolean) {
    if (!tenantId || !runId) return;
    setLoading(true);
    setError(undefined);
    try {
      const next = await evaluationApi.previewImportSource({
        tenantId,
        runId,
        includeAssistantReply: nextIncludeReply,
        ...(nextTextOnly ? { textOnly: true } : {}),
      });
      setPreview(next);
      setIncludeReply(nextIncludeReply);
      setTextOnly(nextTextOnly);
      const suggestion = next.suggestedAssertions.find(
        (item): item is Extract<EvaluationRedesignAssertion, { kind: "text_contains" }> =>
          item.kind === "text_contains",
      );
      setReferenceContains(nextIncludeReply ? (suggestion?.value ?? "") : "");
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirm() {
    if (!suiteId || !preview) return;
    const selectedSuite = suites.find((item) => item.suiteId === suiteId);
    if (!selectedSuite) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const trimmedRef = referenceContains.trim();
      const assertions: EvaluationRedesignAssertion[] =
        includeReply && trimmedRef.length > 0 ? [{ kind: "text_contains", value: trimmedRef }] : [];
      await evaluationApi.importSourceCase(suiteId, {
        tenantId: preview.tenantId,
        runId: preview.runId,
        expectedContentVersion: selectedSuite.contentVersion,
        ...(caseName.trim() ? { caseName: caseName.trim() } : {}),
        includeAssistantReply: includeReply,
        ...(textOnly ? { textOnly: true } : {}),
        assertions,
      });
      onImported?.(selectedSuite.name, selectedSuite.caseCount + 1);
      onClose();
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t("screeningAddSuiteTitle")}
      destroyOnHidden
      footer={
        <Space>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            type="primary"
            loading={submitting}
            disabled={!suiteId || !preview || loading}
            onClick={() => void handleConfirm()}
          >
            {t("screeningImportConfirmBtn")}
          </Button>
        </Space>
      }
    >
      <div className="screening-drawer-stack">
        <p className="screening-form-hint">{t("screeningAddSuiteDesc")}</p>
        {error && <Alert type="error" showIcon title={error} />}

        {loading && !preview ? (
          <div className="eval-redesign-state">
            <Spin />
          </div>
        ) : suites.length === 0 ? (
          <Alert
            type="info"
            showIcon
            title={t("screeningNoActiveSuites")}
            action={
              onOpenSuites ? (
                <Button size="small" onClick={onOpenSuites}>
                  {t("screeningGoCreateSuite")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="screening-form-field">
              <span className="screening-form-label">{t("screeningSelectSuiteLabel")}</span>
              <Select
                showSearch={{ optionFilterProp: "label" }}
                virtual={false}
                placeholder={t("screeningSelectSuitePlaceholder")}
                value={suiteId}
                onChange={(val) => setSuiteId(val)}
                options={suites.map((suite) => ({
                  value: suite.suiteId,
                  label: `${suite.name} (${suite.caseCount})`,
                }))}
              />
            </div>

            <div className="screening-form-field">
              <span className="screening-form-label">{t("screeningImportCaseName")}</span>
              <Input
                value={caseName}
                maxLength={120}
                onChange={(event) => setCaseName(event.target.value)}
              />
            </div>

            {preview && (
              <div className="screening-form-field">
                <Checkbox
                  checked={includeReply}
                  onChange={(event) => void refreshPreview(event.target.checked, textOnly)}
                >
                  {t("screeningImportIncludeReply")}
                </Checkbox>
                <Checkbox
                  checked={textOnly}
                  onChange={(event) => void refreshPreview(includeReply, event.target.checked)}
                >
                  {t("screeningImportTextOnly")}
                </Checkbox>
              </div>
            )}

            {includeReply && (
              <div className="screening-form-field">
                <span className="screening-form-label">{t("screeningImportIncludeReply")}</span>
                <Input.TextArea
                  rows={2}
                  value={referenceContains}
                  onChange={(event) => setReferenceContains(event.target.value)}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
