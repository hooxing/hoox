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

const DEFAULT_IMPORTED_CASE_NAME = "真实对话导入用例";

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
  const [error, setError] = useState<string>();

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
        setError(caught instanceof Error ? caught.message : "检索真实对话失败");
      } finally {
        setLoading(false);
      }
    },
    [api, onAccessRevoked],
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
  }, [open, expectedContentVersion, runSearch]);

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
      setError(caught instanceof Error ? caught.message : "读取 Thread 轮次失败");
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
      setError(caught instanceof Error ? caught.message : "预览对话轮次失败");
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
        setError(caught.message);
        return;
      }
      setError(caught instanceof Error ? caught.message : "导入评测用例失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={`从真实对话导入评测用例 · ${suiteName}`}
      width={900}
      footer={null}
      destroyOnHidden
    >
      <Space orientation="vertical" style={{ width: "100%" }} size={14}>
        <Steps
          current={step}
          size="small"
          items={[
            { title: "搜索并选择 Thread" },
            { title: "选择对话轮次" },
            { title: "预览并导入" },
          ]}
        />
        {conflictVersion !== undefined && (
          <Alert
            type="warning"
            showIcon
            title={`版本冲突：评测集已更新至 v${conflictVersion}`}
            action={
              <Button
                size="small"
                onClick={() => {
                  setVersionToSubmit(conflictVersion);
                  setConflictVersion(undefined);
                  setError(undefined);
                }}
              >
                改用最新版本 v{conflictVersion} 重试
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
          仅导入文本（不复制附件）
        </Checkbox>

        {step === 0 && (
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Alert
              type="info"
              showIcon
              title="仅允许检索 normal 与 api 正式来源；检索、预览与导入均自动写入后台正文读取审计（原因：评测导入）。"
            />
            <Space wrap>
              <Input
                placeholder="关键词（标题 / 输入 / ID）"
                aria-label="来源关键词"
                value={filters.search}
                onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                style={{ width: 220 }}
              />
              <Input
                placeholder="Tenant ID"
                aria-label="来源 Tenant ID"
                value={filters.tenantId}
                onChange={(e) => setFilters({ ...filters, tenantId: e.target.value })}
                style={{ width: 150 }}
              />
              <Input
                placeholder="Thread ID"
                aria-label="来源 Thread ID"
                value={filters.threadId}
                onChange={(e) => setFilters({ ...filters, threadId: e.target.value })}
                style={{ width: 160 }}
              />
              <Input
                placeholder="Agent ID"
                aria-label="来源 Agent ID"
                value={filters.agentDefinitionId}
                onChange={(e) => setFilters({ ...filters, agentDefinitionId: e.target.value })}
                style={{ width: 150 }}
              />
              <Select
                aria-label="来源渠道"
                value={filters.origin}
                onChange={(origin) => setFilters({ ...filters, origin })}
                style={{ width: 170 }}
                options={[
                  { value: "", label: "全部正式（normal / api）" },
                  { value: "normal", label: "normal" },
                  { value: "api", label: "api" },
                ]}
              />
              <Select
                aria-label="来源状态"
                value={filters.status}
                onChange={(status) => setFilters({ ...filters, status })}
                style={{ width: 130 }}
                options={[
                  { value: "", label: "全部状态" },
                  { value: "succeeded", label: "succeeded" },
                  { value: "failed", label: "failed" },
                  { value: "running", label: "running" },
                  { value: "waiting", label: "waiting" },
                  { value: "queued", label: "queued" },
                  { value: "cancelled", label: "cancelled" },
                ]}
              />
              <Button type="primary" loading={loading} onClick={() => void runSearch(filters)}>
                搜索正式对话
              </Button>
            </Space>

            {runs.length === 0 ? (
              <Typography.Text type="secondary">暂无符合条件的正式来源对话</Typography.Text>
            ) : (
              <Space orientation="vertical" style={{ width: "100%" }} size={8}>
                {runs.map((run) => (
                  <div key={`${run.tenantId}:${run.runId}`} className="eval-import-row">
                    <Space orientation="vertical" size={2} style={{ minWidth: 0, flex: 1 }}>
                      <Space wrap>
                        <Typography.Text strong>{run.threadTitle || run.threadId}</Typography.Text>
                        <Tag>{run.origin}</Tag>
                        <Tag>{run.status}</Tag>
                        <Typography.Text type="secondary" className="eval-mono">
                          {run.tenantId} · {run.runId}
                        </Typography.Text>
                      </Space>
                      <Typography.Text type="secondary" ellipsis>
                        {run.userInputPreview ?? "（无用户输入正文）"}
                      </Typography.Text>
                    </Space>
                    <Space>
                      <Button size="small" onClick={() => void selectThread(run)}>
                        选择 Thread
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        disabled={run.userInputPreview === null}
                        onClick={() => void loadPreview(run.tenantId, run.runId, false)}
                      >
                        直接预览
                      </Button>
                    </Space>
                  </div>
                ))}
                {nextCursor && (
                  <Button loading={loading} onClick={() => void runSearch(filters, nextCursor)}>
                    加载更多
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
                Thread：{selectedThread.threadTitle || selectedThread.threadId}（
                {selectedThread.tenantId} / {selectedThread.threadId}）
              </Typography.Text>
              <Button size="small" onClick={() => setStep(0)}>
                返回搜索
              </Button>
            </Space>
            {turns.map((turn, index) => (
              <div key={turn.runId} className="eval-import-row">
                <Space orientation="vertical" size={2} style={{ minWidth: 0, flex: 1 }}>
                  <Space wrap>
                    <Tag color="blue">第 {index + 1} 轮</Tag>
                    <Tag>{turn.origin}</Tag>
                    <Tag>{turn.status}</Tag>
                    <Typography.Text type="secondary" className="eval-mono">
                      {turn.runId} · 附件 {turn.attachmentCount}
                    </Typography.Text>
                  </Space>
                  <Typography.Text ellipsis>
                    {turn.userInputPreview ?? "（尚无用户输入正文）"}
                  </Typography.Text>
                </Space>
                <Button
                  type="primary"
                  size="small"
                  disabled={turn.userInputPreview === null}
                  loading={loading}
                  onClick={() => void loadPreview(turn.tenantId, turn.runId, false)}
                >
                  预览本轮
                </Button>
              </div>
            ))}
          </Space>
        )}

        {step === 2 && preview && (
          <Space orientation="vertical" style={{ width: "100%" }} size={12}>
            <Space style={{ justifyContent: "space-between", width: "100%" }}>
              <Typography.Text strong>导入预览 · 审计 ID：{preview.auditId}</Typography.Text>
              <Button size="small" onClick={() => setStep(turns.length > 0 ? 1 : 0)}>
                重新选择轮次
              </Button>
            </Space>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="来源 Tenant">{preview.tenantId}</Descriptions.Item>
              <Descriptions.Item label="来源渠道">{preview.origin}</Descriptions.Item>
              <Descriptions.Item label="Thread ID">{preview.threadId}</Descriptions.Item>
              <Descriptions.Item label="Run ID">{preview.runId}</Descriptions.Item>
            </Descriptions>

            <div>
              <Typography.Text strong>用户输入正文（将导入为用例输入）</Typography.Text>
              <Input.TextArea
                aria-label="导入输入预览"
                readOnly
                autoSize={{ minRows: 3, maxRows: 8 }}
                value={preview.inputText}
                style={{ marginTop: 6 }}
              />
            </div>

            <div>
              <Typography.Text strong>
                引用附件（{preview.attachments.length}，导入后将复制为评测集持有的受保护副本）
              </Typography.Text>
              <div style={{ marginTop: 6 }}>
                {preview.attachments.length === 0 ? (
                  <Typography.Text type="secondary">无引用附件</Typography.Text>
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
                aria-label="带入该轮回复作为参考"
                checked={includeAssistantReply}
                loading={loading}
                onChange={(checked) => void loadPreview(preview.tenantId, preview.runId, checked)}
              />
              <Typography.Text>
                带入该轮助手回复作为参考（生成 text_contains 断言模板，默认不带）
              </Typography.Text>
            </Space>

            {includeAssistantReply && (
              <Space orientation="vertical" style={{ width: "100%" }} size={8}>
                <Typography.Text type="secondary">
                  助手回复原文参考：
                  {preview.assistantReply ? ` ${preview.assistantReply}` : " （该轮尚无文本回复）"}
                </Typography.Text>
                <Input
                  aria-label="参考断言文本"
                  placeholder="可选 text_contains 断言文本（留空则不生成断言）"
                  value={referenceContains}
                  onChange={(e) => setReferenceContains(e.target.value)}
                />
              </Space>
            )}

            <Space wrap style={{ width: "100%" }}>
              <Tag className="eval-mono">
                目标评测集：{suiteName} (v{versionToSubmit})
              </Tag>
              <Input
                aria-label="导入用例名称"
                placeholder="输入用例名称"
                value={caseName}
                onChange={(e) => setCaseName(e.target.value)}
                style={{ width: 260 }}
              />
              <Button type="primary" loading={loading} onClick={() => void submitImport()}>
                确认导入
              </Button>
            </Space>
          </Space>
        )}
      </Space>
    </Modal>
  );
}
