import type { RunScreeningBatch, RunScreeningEstimate, RunScreeningScope } from "@hoox/protocol";
import { Alert, Button, Drawer, Radio, Segmented, Select, Space } from "antd";
import { useEffect, useMemo, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import { formatScreeningCostUsd, formatScreeningTokens } from "./run-screening-catalog.js";
import type { ScreeningAgentOption } from "./run-screening-settings-drawer.js";
import { workspacePopupClassNames } from "./workspace-label.js";

type LaunchTimePreset = "24h" | "7d" | "30d" | "custom";
type LaunchSelection = NonNullable<RunScreeningScope["selection"]>;
type LaunchOrigin = "all" | "normal" | "api";

export interface RunScreeningLaunchPrefill {
  readonly tenantId?: string;
  readonly agentDefinitionId?: string;
  readonly origin?: "normal" | "api";
  readonly timePreset?: LaunchTimePreset;
}

export interface RunScreeningLaunchDrawerProps {
  readonly open: boolean;
  readonly tenantId: string | undefined;
  readonly workspaceName?: string | undefined;
  /** 与 onWorkspaceChange 同时给出时可在抽屉内换空间；可选范围由空间目录接口决定。 */
  readonly workspaces?: readonly { readonly value: string; readonly label: string }[] | undefined;
  readonly onWorkspaceChange?: ((tenantId: string) => void) | undefined;
  readonly api: RunScreeningApiContract;
  readonly agentOptions: readonly ScreeningAgentOption[];
  readonly prefill?: RunScreeningLaunchPrefill | undefined;
  readonly onClose: () => void;
  readonly onOpenSettings?: () => void;
  readonly onLaunched: (batch: RunScreeningBatch) => void;
}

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
  tenantId,
  workspaceName,
  workspaces,
  onWorkspaceChange,
  api,
  agentOptions,
  prefill,
  onClose,
  onOpenSettings,
  onLaunched,
}: RunScreeningLaunchDrawerProps) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);

  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [agentSelectOpen, setAgentSelectOpen] = useState(false);
  const [timePreset, setTimePreset] = useState<LaunchTimePreset>("7d");
  const [customFrom, setCustomFrom] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() - 7 * 24 * 3_600_000)),
  );
  const [customTo, setCustomTo] = useState(() => toLocalDateTimeInput(new Date()));
  const [origin, setOrigin] = useState<LaunchOrigin>("all");
  const [selection, setSelection] = useState<LaunchSelection>("suspect");
  const [limit, setLimit] = useState<number>(100);

  const [estimate, setEstimate] = useState<RunScreeningEstimate>();
  const [estimating, setEstimating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setAgentSelectOpen(false);
    if (!open) return;
    setError(undefined);
    setAgentIds(prefill?.agentDefinitionId ? [prefill.agentDefinitionId] : []);
    setOrigin(prefill?.origin ?? "all");
    setTimePreset(prefill?.timePreset ?? "7d");
    setSelection("suspect");
    setLimit(100);
  }, [open, prefill?.agentDefinitionId, prefill?.origin, prefill?.timePreset]);

  const scope = useMemo<RunScreeningScope | undefined>(() => {
    if (!tenantId) return undefined;
    const range = resolveWindow(timePreset, customFrom, customTo);
    return {
      tenantId,
      createdFrom: range.createdFrom,
      createdTo: range.createdTo,
      ...(agentIds.length > 0 ? { agentDefinitionIds: agentIds } : {}),
      ...(origin !== "all" ? { origin } : {}),
      selection,
      ...(selection === "all" ? {} : { limit }),
    };
  }, [agentIds, customFrom, customTo, limit, origin, selection, tenantId, timePreset]);

  useEffect(() => {
    if (!open || !scope) return;
    let active = true;
    setEstimating(true);
    setError(undefined);
    void api
      .preview(scope)
      .then((result) => {
        if (active) setEstimate(result);
      })
      .catch((caught) => {
        if (active) {
          setEstimate(undefined);
          setError(adminErrorMessage(caught, t));
        }
      })
      .finally(() => {
        if (active) setEstimating(false);
      });
    return () => {
      active = false;
    };
  }, [api, open, scope, t]);

  const exceedsBackfillCap = selection === "all" && (estimate?.matchedRuns ?? 0) > 1000;

  const canSwitchWorkspace = Boolean(onWorkspaceChange && workspaces && workspaces.length > 1);

  async function handleLaunch() {
    if (!scope) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const batch = await api.launch(scope);
      onLaunched(batch);
      onClose();
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setSubmitting(false);
    }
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
              disabled={!scope || estimating || exceedsBackfillCap || estimate?.plannedRuns === 0}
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

        {(canSwitchWorkspace || workspaceName) && (
          <div className="screening-form-field">
            <span className="screening-form-label">{t("screeningWorkspaceLabel")}</span>
            {canSwitchWorkspace ? (
              <Select
                aria-label={t("screeningWorkspaceLabel")}
                classNames={workspacePopupClassNames}
                showSearch={{ optionFilterProp: "label" }}
                virtual={false}
                value={tenantId}
                options={[...(workspaces ?? [])]}
                onChange={(next) => next && onWorkspaceChange?.(next)}
              />
            ) : (
              <span className="screening-workspace-value">{workspaceName}</span>
            )}
          </div>
        )}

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
            options={agentOptions.map((item) => ({ value: item.id, label: item.name }))}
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
            <span className="screening-form-label">{t("screeningFieldLimit")}</span>
            <Segmented<number>
              value={limit}
              onChange={(val) => setLimit(val)}
              options={[50, 100, 200, 500, 1000].map((value) => ({
                value,
                label: t("screeningLimitUnit", value),
              }))}
            />
          </div>
        )}

        {exceedsBackfillCap && (
          <Alert type="warning" showIcon title={t("screeningBackfillLimitHint")} />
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
                  <small>{t("screeningEstimatePlanned")}</small>
                  <strong>{estimate.plannedRuns.toLocaleString(locale)}</strong>
                </div>
                <div>
                  <small>{t("screeningEstimateCost")}</small>
                  <strong>
                    {formatScreeningCostUsd(estimate.estimatedCostUsd)} ·{" "}
                    {formatScreeningTokens(estimate.estimatedInputTokens, t)}
                  </strong>
                </div>
              </div>
              {estimate.matchedRuns === 0 && (
                <p className="screening-form-hint" role="status">
                  {workspaceName
                    ? t("screeningEstimateZeroHint", workspaceName)
                    : t("screeningEstimateZeroHintGeneric")}
                  {canSwitchWorkspace && t("screeningEstimateZeroSwitchHint")}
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
