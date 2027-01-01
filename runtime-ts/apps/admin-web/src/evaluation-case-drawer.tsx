// 题目编辑抽屉：一次编辑一道题，保存即写入。
import { CaretDownOutlined, CaretRightOutlined } from "@ant-design/icons";
import type {
  EvaluationRedesignAssertion,
  EvaluationRedesignResponse,
  EvaluationToolResponse,
} from "@hoox/protocol";
import { Button, Checkbox, Drawer, Input, InputNumber, Popconfirm } from "antd";
import { type ReactNode, useState } from "react";
import { EvaluationCheckList } from "./evaluation-check-list.js";
import { type CheckRow, fromCheckRow, toCheckRow } from "./evaluation-checks.js";
import {
  EVALUATION_GOAL_MAX_LENGTH,
  EVALUATION_MAX_TURNS_DEFAULT,
  EVALUATION_MAX_TURNS_MAX,
  EVALUATION_MAX_TURNS_MIN,
} from "./evaluation-multiturn.js";
import { useAdminCopy } from "./i18n/copy.js";

export type VisibleCaseItem = Extract<
  EvaluationRedesignResponse<"listCases">["data"],
  { readonly contentAccess: true }
>["items"][number];
type CaseAttachment = VisibleCaseItem["content"]["attachments"][number];

interface ToolResponseRow {
  readonly id: string;
  readonly toolName: string;
  readonly status: number | null;
  readonly body: string;
}

/** 通过校验、可直接写入的题目内容。 */
export interface CaseValue {
  readonly name: string;
  readonly inputText: string;
  readonly goal: string | undefined;
  readonly maxTurns: number;
  readonly assertions: EvaluationRedesignAssertion[];
  readonly toolResponses: EvaluationToolResponse[];
  readonly attachments: readonly CaseAttachment[];
}

type Section = "dialogue" | "tools" | "attachments";

export function EvaluationCaseDrawer({
  item,
  readOnly,
  suiteHasRubric,
  saving,
  notices,
  onSave,
  onRetire,
  onClose,
  onDownload,
  onOpenRun,
}: {
  /** 不传时是新增题目：所有字段为空，不预填任何标准。 */
  readonly item: VisibleCaseItem | undefined;
  readonly readOnly: boolean;
  readonly suiteHasRubric: boolean;
  readonly saving: boolean;
  /** 保存失败、版本冲突等提示。 */
  readonly notices: ReactNode;
  readonly onSave: (value: CaseValue) => void;
  readonly onRetire: () => void;
  readonly onClose: () => void;
  readonly onDownload: (copyId: string, name: string) => void;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const content = item?.content;
  const [name, setName] = useState(item?.name ?? "");
  const [inputText, setInputText] = useState(content?.inputText ?? "");
  const [multiTurn, setMultiTurn] = useState(content?.goal !== undefined);
  const [goal, setGoal] = useState(content?.goal ?? "");
  const [maxTurns, setMaxTurns] = useState(content?.maxTurns ?? EVALUATION_MAX_TURNS_DEFAULT);
  const [checks, setChecks] = useState<readonly CheckRow[]>(() =>
    (content?.assertions ?? []).map(toCheckRow),
  );
  const [responses, setResponses] = useState<readonly ToolResponseRow[]>(() =>
    (content?.toolResponses ?? []).map((response) => ({ id: crypto.randomUUID(), ...response })),
  );
  const [attachments, setAttachments] = useState(content?.attachments ?? []);
  const [opened, setOpened] = useState<ReadonlySet<Section>>(new Set());
  const [error, setError] = useState<string>();

  const toggle = (section: Section) =>
    setOpened((current) => {
      const next = new Set(current);
      if (!next.delete(section)) next.add(section);
      return next;
    });
  const disclosure = (section: Section, label: string) => (
    <Button
      type="text"
      size="small"
      aria-expanded={opened.has(section)}
      icon={opened.has(section) ? <CaretDownOutlined /> : <CaretRightOutlined />}
      onClick={() => toggle(section)}
    >
      {label}
    </Button>
  );

  function save() {
    const fail = (message: string) => setError(message);
    if (!name.trim()) return fail(t("caseNameRequired"));
    if (multiTurn) {
      if (!goal.trim()) return fail(t("evalMultiTurnGoalRequired"));
      if (goal.length > EVALUATION_GOAL_MAX_LENGTH) {
        return fail(t("evalMultiTurnGoalTooLong", EVALUATION_GOAL_MAX_LENGTH));
      }
    }
    const assertions: EvaluationRedesignAssertion[] = [];
    for (const [index, row] of checks.entries()) {
      const result = fromCheckRow(row, suiteHasRubric, t);
      if ("error" in result) return fail(t("checkError", index + 1, result.error));
      assertions.push(result.assertion);
    }
    const toolResponses: EvaluationToolResponse[] = [];
    for (const { toolName, status, body } of responses) {
      if (!toolName.trim() || status === null) return fail(t("toolResponseIncomplete"));
      toolResponses.push({ toolName: toolName.trim(), status, body });
    }
    setError(undefined);
    onSave({
      name: name.trim(),
      inputText,
      goal: multiTurn ? goal : undefined,
      maxTurns,
      assertions,
      toolResponses,
      attachments,
    });
  }

  const requiredCount = checks.filter((row) => row.kind !== "" && row.required).length;
  const weightSum = checks.reduce((sum, row) => sum + (row.kind === "" ? 0 : (row.weight ?? 0)), 0);
  const source = content?.source;
  const priorTurns = content?.priorTurns?.length ?? 0;
  const updateResponse = (id: string, patch: Partial<ToolResponseRow>) =>
    setResponses((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  return (
    <Drawer
      open
      size={920}
      rootClassName="eval-case-drawer"
      title={item ? (readOnly ? t("viewCase") : t("editCase")) : t("addCase")}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="eval-drawer-footer">
          {item && !readOnly && (
            <Popconfirm
              title={t("retireCaseConfirm", item.name)}
              okText={t("remove")}
              cancelText={t("cancel")}
              okButtonProps={{ danger: true }}
              onConfirm={onRetire}
            >
              <Button type="text" danger disabled={saving}>
                {t("retireCase")}
              </Button>
            </Popconfirm>
          )}
          <span className="eval-case-rule">
            {checks.some((row) => row.kind !== "") &&
              (requiredCount > 0
                ? t("checkRuleRequired", requiredCount, weightSum)
                : t("checkRuleScoreOnly", weightSum))}
          </span>
          <Button disabled={saving} onClick={onClose}>
            {readOnly ? t("close") : t("cancel")}
          </Button>
          {!readOnly && (
            <Button type="primary" loading={saving} onClick={save}>
              {t("save")}
            </Button>
          )}
        </div>
      }
    >
      <div className="eval-case-form">
        {notices}
        {error && (
          <p className="eval-form-error" role="alert">
            {error}
          </p>
        )}
        <div className="eval-field">
          <span>{t("caseName")}</span>
          <Input
            aria-label={t("caseName")}
            disabled={readOnly}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="eval-field">
          <span>{multiTurn ? t("evalMultiTurnFirstMessage") : t("userInput")}</span>
          <Input.TextArea
            aria-label={multiTurn ? t("evalMultiTurnFirstMessage") : t("userInput")}
            autoSize={{ minRows: 2, maxRows: 6 }}
            disabled={readOnly}
            value={inputText}
            onChange={(event) => setInputText(event.target.value)}
          />
        </div>

        <div className="eval-case-sections">
          {disclosure(
            "dialogue",
            multiTurn ? t("evalMultiTurnSection", maxTurns) : t("evalMultiTurnToggle"),
          )}
          {(!readOnly || responses.length > 0) &&
            disclosure(
              "tools",
              responses.length > 0
                ? t("configuredToolResponsesCount", responses.length)
                : t("configuredToolResponses"),
            )}
          {attachments.length > 0 &&
            disclosure("attachments", t("caseAttachmentsCount", attachments.length))}
          {source &&
            (onOpenRun ? (
              <Button
                type="link"
                size="small"
                onClick={() => onOpenRun(source.tenantId, source.runId)}
              >
                {t("fromRealConversation")}
              </Button>
            ) : (
              <span>{t("fromRealConversation")}</span>
            ))}
          {priorTurns > 0 && <span>{t("includesPriorTurns", priorTurns)}</span>}
        </div>

        {opened.has("dialogue") && (
          <div className="eval-case-panel">
            <Checkbox
              disabled={readOnly}
              checked={multiTurn}
              onChange={(event) => setMultiTurn(event.target.checked)}
            >
              {t("evalMultiTurnEnable")}
            </Checkbox>
            {multiTurn && (
              <>
                <div className="eval-field">
                  <span>{t("evalMultiTurnGoal")}</span>
                  <Input.TextArea
                    aria-label={t("evalMultiTurnGoal")}
                    autoSize={{ minRows: 3, maxRows: 10 }}
                    disabled={readOnly}
                    placeholder={t("evalMultiTurnGoalPlaceholder")}
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                  />
                </div>
                <div className="eval-check-inline">
                  {t("evalMultiTurnMaxTurns")}
                  <InputNumber
                    aria-label={t("evalMultiTurnMaxTurns")}
                    min={EVALUATION_MAX_TURNS_MIN}
                    max={EVALUATION_MAX_TURNS_MAX}
                    precision={0}
                    disabled={readOnly}
                    value={maxTurns}
                    onChange={(value) => setMaxTurns(value ?? EVALUATION_MAX_TURNS_DEFAULT)}
                  />
                </div>
              </>
            )}
          </div>
        )}

        {opened.has("tools") && (
          <section className="eval-case-panel" aria-label={t("configuredToolResponses")}>
            {responses.map((response, index) => (
              <div className="eval-tool-response-row" key={response.id}>
                <Input
                  aria-label={t("toolResponseName", index + 1)}
                  className="eval-mono"
                  disabled={readOnly}
                  placeholder={t("toolName")}
                  value={response.toolName}
                  onChange={(event) =>
                    updateResponse(response.id, { toolName: event.target.value })
                  }
                />
                <InputNumber
                  aria-label={t("toolResponseStatus", index + 1)}
                  controls={false}
                  min={100}
                  max={599}
                  precision={0}
                  disabled={readOnly}
                  placeholder={t("toolResponseStatusHint")}
                  value={response.status}
                  onChange={(status) => updateResponse(response.id, { status })}
                />
                <Input.TextArea
                  aria-label={t("toolResponseBody", index + 1)}
                  className="eval-mono"
                  autoSize={{ minRows: 1, maxRows: 6 }}
                  disabled={readOnly}
                  placeholder={t("toolResponseBodyHint")}
                  value={response.body}
                  onChange={(event) => updateResponse(response.id, { body: event.target.value })}
                />
                {!readOnly && (
                  <Button
                    type="text"
                    size="small"
                    onClick={() =>
                      setResponses((rows) => rows.filter((row) => row.id !== response.id))
                    }
                  >
                    {t("remove")}
                  </Button>
                )}
              </div>
            ))}
            {!readOnly && (
              <div>
                <Button
                  size="small"
                  onClick={() =>
                    setResponses((rows) => [
                      ...rows,
                      { id: crypto.randomUUID(), toolName: "", status: null, body: "" },
                    ])
                  }
                >
                  {t("addToolResponse")}
                </Button>
              </div>
            )}
          </section>
        )}

        {opened.has("attachments") && (
          <ul className="eval-case-panel eval-attachment-list">
            {attachments.map((attachment) => {
              const key =
                attachment.kind === "protected_copy"
                  ? attachment.copyId
                  : attachment.kind === "resource"
                    ? `${attachment.resourceId}:${attachment.versionId}`
                    : attachment.artifactId;
              return (
                <li key={key}>
                  <span>
                    {attachment.kind === "protected_copy"
                      ? t("protectedCopySize", attachment.name, attachment.sizeBytes)
                      : t("caseAttachment")}
                  </span>
                  {attachment.kind === "protected_copy" && (
                    <Button
                      size="small"
                      onClick={() => onDownload(attachment.copyId, attachment.name)}
                    >
                      {t("downloadProtectedCopy")}
                    </Button>
                  )}
                  {!readOnly && (
                    <Button
                      size="small"
                      type="text"
                      danger
                      onClick={() =>
                        setAttachments((items) => items.filter((entry) => entry !== attachment))
                      }
                    >
                      {t("remove")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <section className="eval-case-checks" aria-label={t("checks")}>
          <h3>{checks.length > 0 ? t("checksCount", checks.length) : t("checks")}</h3>
          {multiTurn && <p className="eval-multiturn-scope">{t("evalMultiTurnAssertionScope")}</p>}
          <EvaluationCheckList rows={checks} readOnly={readOnly} onChange={setChecks} />
        </section>
      </div>
    </Drawer>
  );
}
