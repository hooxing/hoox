import type {
  RunScreeningGroup,
  RunScreeningGroupEstimate,
  RunScreeningGroupScope,
} from "@hoox/protocol";
import { Alert, Button, Drawer, Input, Radio, Segmented, Select, Space } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { type AgentOption, agentOptionLabel, historyAgentOptions } from "./agent-options.js";
import { AdminApiError } from "./api.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import {
  createScreeningIdempotencyKey,
  type RunScreeningApiContract,
} from "./run-screening-api.js";
import { formatScreeningCostUsd, formatScreeningTokens } from "./run-screening-catalog.js";
import { workspacePopupClassNames } from "./workspace-label.js";

type LaunchTimePreset = "24h" | "7d" | "30d" | "custom";
type LaunchSelection = NonNullable<RunScreeningGroupScope["selection"]>;
type LaunchOrigin = "all" | "normal" | "api";

export interface RunScreeningLaunchPrefill {
  readonly tenantId?: string;
  readonly agentDefinitionId?: string;
  readonly origin?: "normal" | "api";
  readonly timePreset?: LaunchTimePreset;
}

export interface RunScreeningLaunchDrawerProps {
  readonly open: boolean;
  /** 可单独选择的空间；默认覆盖全部空间。 */
  readonly workspaces: readonly { readonly value: string; readonly label: string }[];
  readonly api: RunScreeningApiContract;
  readonly agentOptions: readonly AgentOption[];
  readonly prefill?: RunScreeningLaunchPrefill | undefined;
  readonly onClose: () => void;
  readonly onOpenSettings?: () => void;
  readonly onLaunched: (group: RunScreeningGroup) => void;
}

/** 与服务端单批上限一致；预览返回 maximumRuns 时以返回值为准。 */
const maximumBatchSize = 1000;
const limitPresets = [50, 100, 500];
/** 合并连续改动（打开时的预填、逐字输入条数），服务端不会为中途的范围白算一遍。 */
const previewDelayMs = 250;

function toLocalDateTimeInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function resolveWindow(
  preset: LaunchTimePreset,
  customFrom: string,
  customTo: string,
): { readonly createdFrom: string; readonly createdTo: string } {
  const now = new Date();
  if (preset === "custom") {
    const parsedFrom = Date.parse(customFrom);
    const parsedTo = Date.parse(customTo);
    return {
      createdFrom: Number.isFinite(parsedFrom)
        ? new Date(parsedFrom).toISOString()
        : new Date(now.getTime() - 7 * 24 * 3_600_000).toISOString(),
      createdTo: Number.isFinite(parsedTo) ? new Date(parsedTo).toISOString() : now.toISOString(),
    };
  }
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return {
    createdFrom: new Date(now.getTime() - hours * 3_600_000).toISOString(),
    createdTo: now.toISOString(),
  };
}

export function RunScreeningLaunchDrawer({
  open,
  workspaces,
  api,
  agentOptions,
  prefill,
  onClose,
  onOpenSettings,
  onLaunched,
}: RunScreeningLaunchDrawerProps) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);

  const [tenantId, setTenantId] = useState("");
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [agentSelectOpen, setAgentSelectOpen] = useState(false);
  const [timePreset, setTimePreset] = useState<LaunchTimePreset>("7d");
  const [customFrom, setCustomFrom] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() - 7 * 24 * 3_600_000)),
  );
  const [customTo, setCustomTo] = useState(() => toLocalDateTimeInput(new Date()));
  const [origin, setOrigin] = useState<LaunchOrigin>("all");
  const [selection, setSelection] = useState<LaunchSelection>("suspect");
  const [limitText, setLimitText] = useState("100");

  // 预览与生成它的范围绑在一起，避免用旧确认凭证提交新条件。
  const [previewed, setPreviewed] = useState<{
    readonly scope: RunScreeningGroupScope;
    readonly estimate: RunScreeningGroupEstimate;
  }>();
  const [previewRound, setPreviewRound] = useState(0);
  const [estimating, setEstimating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string>();
  const [previewError, setPreviewError] = useState<string>();
  const attempt = useRef<{ readonly confirmation: string; readonly key: string }>(undefined);

  useEffect(() => {
    setAgentSelectOpen(false);
    if (!open) return;
    setError(undefined);
    setPreviewError(undefined);
    setStale(false);
    setPreviewed(undefined);
    setTenantId(prefill?.tenantId ?? "");
    setAgentIds(prefill?.agentDefinitionId ? [prefill.agentDefinitionId] : []);
    setOrigin(prefill?.origin ?? "all");
    setTimePreset(prefill?.timePreset ?? "7d");
    setSelection("suspect");
    setLimitText("100");
  }, [open, prefill?.tenantId, prefill?.agentDefinitionId, prefill?.origin, prefill?.timePreset]);

  const requestedLimit = /^\d+$/u.test(limitText.trim()) ? Number(limitText.trim()) : 0;
  const invalidLimit = selection !== "all" && !(requestedLimit >= 1);
  // 超过单批上限时按上限预览：匹配数不超过上限时结果相同，超过时禁止确认。
  const limit = Math.min(requestedLimit, maximumBatchSize);

  const scope = useMemo<RunScreeningGroupScope | undefined>(() => {
    if (invalidLimit) return undefined;
    // previewRound 变化时按当前时间重新计算相对时间范围。
    void previewRound;
    const range = resolveWindow(timePreset, customFrom, customTo);
    return {
      ...(tenantId ? { tenantId } : {}),
      createdFrom: range.createdFrom,
      createdTo: range.createdTo,
      ...(agentIds.length > 0 ? { agentDefinitionIds: agentIds } : {}),
      ...(origin !== "all" ? { origin } : {}),
      selection,
      ...(selection === "all" ? {} : { limit }),
    };
  }, [
    agentIds,
    customFrom,
    customTo,
    invalidLimit,
    limit,
    origin,
    previewRound,
    selection,
    tenantId,
    timePreset,
  ]);

  useEffect(() => {
    if (!open || !scope) return;
    const controller = new AbortController();
    setEstimating(true);
    setError(undefined);
    setPreviewError(undefined);
    const timer = window.setTimeout(() => {
      void api
        .previewGroup(scope, controller.signal)
        .then((estimate) => {
          if (!controller.signal.aborted) setPreviewed({ scope, estimate });
        })
        .catch((caught) => {
          if (controller.signal.aborted) return;
          setPreviewed(undefined);
          setPreviewError(adminErrorMessage(caught, t));
        })
        .finally(() => {
          if (!controller.signal.aborted) setEstimating(false);
        });
    }, previewDelayMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, open, scope, t]);

  const estimate = previewed && previewed.scope === scope ? previewed.estimate : undefined;
  const maximumRuns = estimate?.maximumRuns ?? maximumBatchSize;
  const plannedRuns = estimate
    ? selection === "all"
      ? estimate.plannedRuns
      : Math.min(estimate.matchedRuns, requestedLimit)
    : 0;
  const overLimit = plannedRuns > maximumRuns;
  const fewerThanRequested =
    selection !== "all" && estimate !== undefined && requestedLimit > estimate.matchedRuns;

  async function handleLaunch() {
    if (!scope || !estimate) return;
    setSubmitting(true);
    setError(undefined);
    // 同一份预览的重试沿用同一个幂等键，不会重复创建批次。
    if (attempt.current?.confirmation !== estimate.confirmation)
      attempt.current = {
        confirmation: estimate.confirmation,
        key: createScreeningIdempotencyKey(),
      };
    try {
      const group = await api.launchGroup(scope, estimate.confirmation, attempt.current.key);
      onLaunched(group);
      onClose();
    } catch (caught) {
      if (caught instanceof AdminApiError && caught.status === 409) setStale(true);
      else setError(adminErrorMessage(caught, t));
    } finally {
      setSubmitting(false);
    }
  }

  function handleRepreview() {
    setStale(false);
    setPreviewed(undefined);
    setPreviewRound((round) => round + 1);
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t("screeningLaunchTitle")}
      size="large"
      destroyOnHidden
      footer={
        <div className="screening-drawer-foot is-end">
          <Space>
            <Button onClick={onClose}>{t("cancel")}</Button>
            <Button
              type="primary"
              loading={submitting}
              disabled={!estimate || estimating || stale || overLimit || plannedRuns === 0}
              onClick={() => void handleLaunch()}
            >
              {t("screeningLaunchSubmit")}
            </Button>
          </Space>
        </div>
      }
    >
      <div className="screening-drawer-stack">
        <p className="screening-form-hint">{t("screeningLaunchDesc")}</p>
        {error && <Alert type="error" showIcon title={error} />}

        {stale && (
          <Alert
            type="warning"
            showIcon
            title={t("screeningPreviewStale")}
            action={
              <Button size="small" onClick={handleRepreview}>
                {t("screeningRepreview")}
              </Button>
            }
          />
        )}

        <div className="screening-form-field">
          <span className="screening-form-label">{t("screeningWorkspaceLabel")}</span>
          <Select
            aria-label={t("screeningWorkspaceLabel")}
            classNames={workspacePopupClassNames}
            showSearch={{ optionFilterProp: "label" }}
            virtual={false}
            value={tenantId}
            options={[{ value: "", label: t("screeningAllWorkspaces") }, ...workspaces]}
            onChange={setTenantId}
          />
        </div>

        <div className="screening-form-field">
          <span className="screening-form-label">{t("screeningFieldAgents")}</span>
          <Select
            mode="multiple"
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            virtual={false}
            open={agentSelectOpen}
            onOpenChange={setAgentSelectOpen}
            onSelect={() => setAgentSelectOpen(false)}
            placeholder={t("screeningAllAgentsScope")}
            value={agentIds}
            onChange={(values) => setAgentIds(values)}
            options={historyAgentOptions(agentOptions).map((item) => ({
              value: item.id,
              label: agentOptionLabel(item, t),
            }))}
          />
        </div>

        <div className="screening-form-field">
          <span className="screening-form-label">{t("screeningFieldTimeWindow")}</span>
          <Segmented<LaunchTimePreset>
            value={timePreset}
            onChange={(val) => setTimePreset(val)}
            options={[
              { value: "24h", label: t("last24HoursOption") },
              { value: "7d", label: t("last7Days") },
              { value: "30d", label: t("last30Days") },
              { value: "custom", label: t("customRange") },
            ]}
          />
          {timePreset === "custom" && (
            <div className="screening-review-grid">
              <div className="screening-form-field">
                <label htmlFor="screening-from">{t("createdAfter")}</label>
                <input
                  id="screening-from"
                  type="datetime-local"
                  className="admin-input"
                  value={customFrom}
                  onChange={(event) => setCustomFrom(event.target.value)}
                />
              </div>
              <div className="screening-form-field">
                <label htmlFor="screening-to">{t("createdBefore")}</label>
                <input
                  id="screening-to"
                  type="datetime-local"
                  className="admin-input"
                  value={customTo}
                  onChange={(event) => setCustomTo(event.target.value)}
                />
              </div>
            </div>
          )}
        </div>

        <div className="screening-form-field">
          <span className="screening-form-label">{t("screeningFieldOrigin")}</span>
          <Radio.Group
            value={origin}
            onChange={(event) => setOrigin(event.target.value as LaunchOrigin)}
            options={[
              { value: "all", label: t("screeningOriginAll") },
              { value: "normal", label: t("sourceUserApp") },
              { value: "api", label: "API" },
            ]}
          />
        </div>

        <div className="screening-form-field">
          <span className="screening-form-label">{t("screeningFieldSelection")}</span>
          <Segmented<LaunchSelection>
            value={selection}
            onChange={(val) => setSelection(val)}
            options={[
              { value: "suspect", label: t("screeningSelectionSuspect") },
              { value: "recent", label: t("screeningSelectionRecent") },
              { value: "random", label: t("screeningSelectionRandom") },
              { value: "all", label: t("screeningSelectionAll") },
            ]}
          />
        </div>

        {selection !== "all" && (
          <div className="screening-form-field">
            <label className="screening-form-label" htmlFor="screening-limit">
              {t("screeningFieldLimit")}
            </label>
            <div className="screening-limit-row">
              <Input
                id="screening-limit"
                className="screening-limit-input"
                inputMode="numeric"
                value={limitText}
                status={invalidLimit ? "error" : ""}
                onChange={(event) => setLimitText(event.target.value)}
              />
              {limitPresets.map((value) => (
                <Button
                  key={value}
                  size="small"
                  aria-pressed={requestedLimit === value}
                  type={requestedLimit === value ? "primary" : "default"}
                  onClick={() => setLimitText(String(value))}
                >
                  {t("screeningLimitUnit", value)}
                </Button>
              ))}
            </div>
            {invalidLimit && (
              <p className="screening-form-hint" role="alert">
                {t("screeningLimitInvalid")}
              </p>
            )}
          </div>
        )}

        {overLimit && (
          <Alert type="warning" showIcon title={t("screeningBatchLimitReason", maximumRuns)} />
        )}

        {previewError && !estimating && !invalidLimit && (
          <Alert
            type="error"
            showIcon
            title={t("screeningPreviewFailed")}
            description={
              <>
                <div>{previewError}</div>
                <div>{t("screeningPreviewFailedHint")}</div>
              </>
            }
            action={
              <Button size="small" onClick={handleRepreview}>
                {t("retry")}
              </Button>
            }
          />
        )}

        <div className="screening-form-field">
          {estimating ? (
            <p className="screening-form-hint">{t("screeningEstimateLoading")}</p>
          ) : estimate ? (
            <>
              <div className="screening-estimate-grid">
                <div>
                  <small>{t("screeningEstimateMatched")}</small>
                  <strong>
                    {estimate.matchedRuns.toLocaleString(locale)} (
                    {t("screeningEstimateSuspicious")}{" "}
                    {estimate.suspiciousRuns.toLocaleString(locale)})
                  </strong>
                </div>
                <div>
                  <small>{t("screeningEstimateSpaces")}</small>
                  <strong>{estimate.spaces.length.toLocaleString(locale)}</strong>
                </div>
                <div>
                  <small>{t("screeningEstimatePlanned")}</small>
                  <strong>{plannedRuns.toLocaleString(locale)}</strong>
                </div>
                <div>
                  <small>{t("screeningEstimateCost")}</small>
                  <strong>
                    {overLimit
                      ? "—"
                      : `${formatScreeningCostUsd(estimate.estimatedCostUsd)} · ${formatScreeningTokens(estimate.estimatedInputTokens, t)}`}
                  </strong>
                </div>
              </div>
              {estimate.suspiciousRuns > 0 && (
                <p className="screening-form-hint">{t("screeningEstimateSignalsHint")}</p>
              )}
              {fewerThanRequested && estimate.matchedRuns > 0 && (
                <p className="screening-form-hint" role="status">
                  {t(
                    "screeningLimitExceedsMatched",
                    requestedLimit.toLocaleString(locale),
                    estimate.matchedRuns.toLocaleString(locale),
                  )}
                </p>
              )}
              {estimate.matchedRuns === 0 && (
                <p className="screening-form-hint" role="status">
                  {tenantId
                    ? t(
                        "screeningEstimateZeroHint",
                        workspaces.find((item) => item.value === tenantId)?.label ??
                          t("unknownWorkspace"),
                      )
                    : t("screeningEstimateZeroHintGeneric")}
                  {tenantId ? t("screeningEstimateZeroSwitchHint") : ""}
                </p>
              )}
            </>
          ) : null}
        </div>

        {estimate && !estimate.credentialConfigured && (
          <Alert
            type="info"
            showIcon
            title={t("screeningRuleOnlyHint")}
            action={
              onOpenSettings ? (
                <Button size="small" onClick={onOpenSettings}>
                  {t("screeningSettingsBtn")}
                </Button>
              ) : undefined
            }
          />
        )}
      </div>
    </Drawer>
  );
}
