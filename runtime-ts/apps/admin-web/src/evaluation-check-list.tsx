// 检查项列表：一行一条，检查方式、内容、权重、必须满足。
import { CloseOutlined, PlusOutlined } from "@ant-design/icons";
import { Button, Checkbox, Input, InputNumber, Select } from "antd";
import {
  type CheckKind,
  type CheckRow,
  checkKindGroups,
  checkKindLabel,
  emptyCheckRow,
} from "./evaluation-checks.js";
import { useAdminCopy } from "./i18n/copy.js";

export function EvaluationCheckList({
  rows,
  readOnly,
  onChange,
}: {
  readonly rows: readonly CheckRow[];
  readonly readOnly: boolean;
  readonly onChange: (rows: readonly CheckRow[]) => void;
}) {
  const { t } = useAdminCopy();
  const update = (id: string, patch: Partial<CheckRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  // 一道题只能有一条脚本评分。
  const hasScript = rows.some((row) => row.kind === "local_grader");

  return (
    <div className="eval-checks">
      {rows.length > 0 && (
        <div className="eval-check-row eval-check-head" aria-hidden="true">
          <span>{t("checkKind")}</span>
          <span>{t("checkContent")}</span>
          <span>{t("checkWeight")}</span>
          <span>{t("checkRequired")}</span>
          <span />
        </div>
      )}
      {rows.map((row, index) => (
        <div className="eval-check-row" key={row.id}>
          <Select<CheckKind>
            aria-label={t("checkKindN", index + 1)}
            disabled={readOnly}
            placeholder={t("checkKind")}
            value={row.kind === "" ? null : row.kind}
            popupMatchSelectWidth={false}
            listHeight={400}
            virtual={false}
            options={checkKindGroups.map((group) => ({
              label: t(group.label),
              options: group.kinds.map((kind) => ({
                value: kind,
                label: checkKindLabel(kind, t),
                disabled: kind === "local_grader" && row.kind !== kind && hasScript,
              })),
            }))}
            // 换检查方式只清掉内容，权重和必须满足照旧。
            onChange={(kind) =>
              onChange(
                rows.map((item) =>
                  item.id === row.id
                    ? {
                        ...emptyCheckRow(),
                        id: item.id,
                        kind,
                        weight: item.weight,
                        required: item.required,
                      }
                    : item,
                ),
              )
            }
          />
          <div className="eval-check-content">
            <CheckContent
              row={row}
              index={index + 1}
              readOnly={readOnly}
              onChange={(patch) => update(row.id, patch)}
            />
          </div>
          <InputNumber
            aria-label={t("checkWeightN", index + 1)}
            className="eval-check-weight"
            controls={false}
            disabled={readOnly}
            min={0}
            max={100}
            value={row.weight}
            onChange={(weight) => update(row.id, { weight })}
          />
          <span className="eval-check-required">
            <Checkbox
              aria-label={t("checkRequiredN", index + 1)}
              disabled={readOnly}
              checked={row.required}
              onChange={(event) => update(row.id, { required: event.target.checked })}
            />
          </span>
          {readOnly ? (
            <span />
          ) : (
            <Button
              type="text"
              size="small"
              aria-label={t("removeCheckN", index + 1)}
              icon={<CloseOutlined />}
              onClick={() => onChange(rows.filter((item) => item.id !== row.id))}
            />
          )}
        </div>
      ))}
      {!readOnly && (
        <div>
          <Button icon={<PlusOutlined />} onClick={() => onChange([...rows, emptyCheckRow()])}>
            {t("addCheck")}
          </Button>
        </div>
      )}
    </div>
  );
}

function CheckContent({
  row,
  index,
  readOnly,
  onChange,
}: {
  readonly row: CheckRow;
  readonly index: number;
  readonly readOnly: boolean;
  readonly onChange: (patch: Partial<CheckRow>) => void;
}) {
  const { t } = useAdminCopy();
  const input = (label: string, placeholder: string, className?: string) => (
    <Input
      aria-label={t("checkFieldN", index, label)}
      className={className}
      disabled={readOnly}
      placeholder={placeholder}
      value={row.content}
      onChange={(event) => onChange({ content: event.target.value })}
    />
  );
  switch (row.kind) {
    case "":
      return <span className="eval-check-static">{t("checkPickKind")}</span>;
    case "model_check":
      return input(t("checkStatement"), t("checkStatementHint"));
    case "model_score":
      return (
        <>
          <Input.TextArea
            aria-label={t("checkFieldN", index, t("checkRubric"))}
            autoSize={{ minRows: 1, maxRows: 5 }}
            disabled={readOnly}
            placeholder={
              row.source?.kind === "model_score" && row.source.rubric === undefined
                ? t("checkRubricInherited")
                : t("checkRubricHint")
            }
            value={row.content}
            onChange={(event) => onChange({ content: event.target.value })}
          />
          <span className="eval-check-inline">
            {t("checkMinimum")}
            <InputNumber
              aria-label={t("checkFieldN", index, t("checkMinimum"))}
              className="eval-check-weight"
              controls={false}
              disabled={readOnly}
              min={0}
              max={1}
              placeholder="0–1"
              value={row.minimumScore}
              onChange={(minimumScore) => onChange({ minimumScore })}
            />
          </span>
        </>
      );
    case "text_contains":
    case "text_not_contains":
      return input(t("checkText"), t("checkText"));
    case "text_regex":
    case "text_not_regex":
      return input(t("regularExpression"), t("regularExpression"), "eval-mono");
    case "tool_called":
    case "tool_not_called":
      return (
        <>
          {input(t("toolName"), t("toolName"), "eval-mono")}
          <Checkbox
            className="eval-check-inline"
            disabled={readOnly}
            checked={row.requireSuccess}
            onChange={(event) => onChange({ requireSuccess: event.target.checked })}
          >
            {t(
              row.kind === "tool_not_called"
                ? "countOnlySuccessfulToolCalls"
                : "requireToolSuccess",
            )}
          </Checkbox>
        </>
      );
    case "tool_called_args":
      return (
        <>
          {input(t("toolName"), t("toolName"), "eval-mono")}
          <Input
            aria-label={t("checkFieldN", index, t("expectedToolArgsJson"))}
            className="eval-mono eval-check-args"
            disabled={readOnly}
            placeholder={t("checkArgsHint")}
            value={row.args}
            onChange={(event) => onChange({ args: event.target.value })}
          />
        </>
      );
    case "artifact_exists":
      return input(t("checkFileName"), t("artifactNameOptional"), "eval-mono");
    case "local_grader":
      return <span className="eval-check-static">{t("assertionScriptGraderHint")}</span>;
  }
}
