import type {
  RunScreeningGroupEstimate,
  RunScreeningProfile,
  RunScreeningSettings,
} from "@hoox/protocol";
import { Alert, Button, Checkbox, Input, Modal, Radio, Select, Spin, Switch } from "antd";
import { useEffect, useMemo, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import {
  type AgentOption,
  agentOptionLabel,
  selectableAgentOptions,
  toAgentOption,
} from "./agent-options.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import { formatScreeningCostUsd, formatScreeningTokens } from "./run-screening-catalog.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

const defaultContext = {
  default: { mode: "summary", redact: true, includeFiles: false },
  agents: [],
} satisfies NonNullable<RunScreeningSettings["context"]>;

/** 筛查设置全平台一份，放在「平台管理」。 */
export function RunScreeningSettingsPage({
  api,
  agentApi,
}: {
  readonly api: RunScreeningApiContract;
  readonly agentApi: AgentDefinitionApiContract;
}) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);
  const [settings, setSettings] = useState<RunScreeningSettings>();
  const [agentOptions, setAgentOptions] = useState<readonly AgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const [replacingKey, setReplacingKey] = useState(false);
  const [editingContext, setEditingContext] = useState(false);

  const [apiKeyInput, setApiKeyInput] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoScopeMode, setAutoScopeMode] = useState<"all" | "selected">("all");
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [context, setContext] =
    useState<NonNullable<RunScreeningSettings["context"]>>(defaultContext);
  const [contextAgent, setContextAgent] = useState("");

  const [estimate, setEstimate] = useState<RunScreeningGroupEstimate>();
  const [estimating, setEstimating] = useState(false);
  const [confirmingScope, setConfirmingScope] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .getSettings()
      .then((loaded) => {
        if (!active) return;
        setSettings(loaded);
        setAutoEnabled(loaded.automatic.enabled);
        setAutoScopeMode(loaded.automatic.agentDefinitionIds.length > 0 ? "selected" : "all");
        setSelectedAgentIds([...loaded.automatic.agentDefinitionIds]);
        setContext(loaded.context ?? defaultContext);
      })
      .catch((caught) => {
        if (active) setError(adminErrorMessage(caught, t));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void agentApi
      .listAgentDefinitions()
      .then((definitions) => {
        if (!active) return;
        setAgentOptions(
          definitions.items.map((item) =>
            toAgentOption(item, item.revision?.displayName?.trim() || t("agentNameUnavailable")),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [agentApi, api, t]);

  const effectiveAgentIds = useMemo(
    () => (autoScopeMode === "selected" ? selectedAgentIds : []),
    [autoScopeMode, selectedAgentIds],
  );

  // 开启或查看全量筛查配置时，用近 7 天真实运行量估算每 7 天和每 30 天费用。
  const readable = settings !== undefined;
  useEffect(() => {
    if (!readable) return;
    let active = true;
    setEstimating(true);
    const now = new Date();
    const from = new Date(now.getTime() - 7 * 24 * 3_600_000);
    void api
      .previewGroup({
        createdFrom: from.toISOString(),
        createdTo: now.toISOString(),
        selection: "all",
        ...(effectiveAgentIds.length > 0 ? { agentDefinitionIds: effectiveAgentIds } : {}),
      })
      .then((preview) => {
        if (active) setEstimate(preview);
      })
      .catch(() => {
        if (active) setEstimate(undefined);
      })
      .finally(() => {
        if (active) setEstimating(false);
      });
    return () => {
      active = false;
    };
  }, [api, effectiveAgentIds, readable]);

  const trimmedKey = apiKeyInput.trim();
  const willHaveKey = clearKey ? false : Boolean(settings?.credentialConfigured || trimmedKey);
  const agentProfile = context.agents.find((entry) => entry.agentDefinitionId === contextAgent);
  const currentProfile = agentProfile?.profile ?? context.default;
  function updateProfile(change: Partial<RunScreeningProfile>) {
    if (!contextAgent) setContext({ ...context, default: { ...currentProfile, ...change } });
    else
      setContext({
        ...context,
        agents: [
          ...context.agents.filter((entry) => entry.agentDefinitionId !== contextAgent),
          { agentDefinitionId: contextAgent, profile: { ...currentProfile, ...change } },
        ],
      });
  }

  const nextAutomaticEnabled = willHaveKey && autoEnabled;
  const savedAgentIds = settings?.automatic.agentDefinitionIds ?? [];
  // 与服务端判断一致：开启或改动 Agent 范围即覆盖全部空间。
  const extendsToAllSpaces =
    nextAutomaticEnabled &&
    settings !== undefined &&
    (!settings.automatic.enabled ||
      savedAgentIds.length !== effectiveAgentIds.length ||
      !effectiveAgentIds.every((id) => savedAgentIds.includes(id)));

  function handleSaveClick() {
    if (extendsToAllSpaces) setConfirmingScope(true);
    else void handleSave();
  }

  async function handleSave() {
    setConfirmingScope(false);
    setSaving(true);
    setSaved(false);
    setError(undefined);
    try {
      const updated = await api.saveSettings({
        ...(clearKey ? { apiKey: null } : trimmedKey ? { apiKey: trimmedKey } : {}),
        automatic: {
          enabled: nextAutomaticEnabled,
          agentDefinitionIds: nextAutomaticEnabled ? effectiveAgentIds : [],
        },
        context,
      });
      setSettings(updated);
      setApiKeyInput("");
      setClearKey(false);
      setReplacingKey(false);
      setSaved(true);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setSaving(false);
    }
  }

  const weeklyRuns = estimate?.matchedRuns ?? 0;
  const dailyRuns = weeklyRuns > 0 ? Math.max(1, Math.round(weeklyRuns / 7)) : 0;
  const weeklyCost = estimate?.estimatedCostUsd ?? 0;
  const monthlyCost = weeklyCost * (30 / 7);

  return (
    <main className="admin-page agent-page-wide workspace-page screening-settings">
      <WorkspacePageHead
        title={t("screeningSettingsTitle")}
        description={
          <span className="screening-sub-tag">{t("screeningSettingsPlatformWide")}</span>
        }
        actions={
          <Button
            type="primary"
            loading={saving}
            disabled={!settings || loading}
            onClick={handleSaveClick}
          >
            {t("screeningSaveSettingsBtn")}
          </Button>
        }
      />
      {saved && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setSaved(false)}
          title={t("screeningSettingsSaved")}
        />
      )}
      {error && <Alert type="error" showIcon title={error} />}
      {loading ? (
        <div className="eval-redesign-state">
          <Spin aria-label={t("loadingEllipsis2")} />
        </div>
      ) : !settings ? null : (
        <div className="screening-drawer-stack">
          <section className="admin-card screening-settings-section">
            <div className="screening-settings-title">
              <h2>{t("screeningKeySectionTitle")}</h2>
              <span
                className={`screening-pill ${
                  settings?.credentialConfigured && !clearKey ? "is-lime" : "is-muted"
                }`}
              >
                {settings?.credentialConfigured && !clearKey
                  ? t("screeningApiKeyConfigured")
                  : t("screeningApiKeyMissing")}
              </span>
            </div>

            <Alert type="warning" showIcon title={t("screeningKeyGoogleNotice")} />

            {clearKey ? (
              <div className="screening-drawer-stack">
                <Alert type="warning" showIcon title={t("screeningKeyClearedNote")} />
                <div>
                  <Button size="small" onClick={() => setClearKey(false)}>
                    {t("screeningKeyUndoClearBtn")}
                  </Button>
                </div>
              </div>
            ) : settings?.credentialConfigured && !replacingKey ? (
              <div className="screening-settings-actions">
                <Button onClick={() => setReplacingKey(true)}>{t("screeningKeyReplaceBtn")}</Button>
                <Button
                  danger
                  onClick={() => {
                    setClearKey(true);
                    setApiKeyInput("");
                    setAutoEnabled(false);
                  }}
                >
                  {t("screeningKeyClearBtn")}
                </Button>
              </div>
            ) : (
              <div className="screening-form-field">
                <Input.Password
                  aria-label={t("screeningKeySectionTitle")}
                  value={apiKeyInput}
                  autoComplete="new-password"
                  placeholder={
                    settings?.credentialConfigured
                      ? t("screeningKeyPlaceholderReplace")
                      : t("screeningKeyPlaceholderNew")
                  }
                  onChange={(event) => setApiKeyInput(event.target.value)}
                />
                {settings?.credentialConfigured && (
                  <div>
                    <Button
                      size="small"
                      onClick={() => {
                        setReplacingKey(false);
                        setApiKeyInput("");
                      }}
                    >
                      {t("cancel")}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </section>
          <section className="admin-card screening-settings-section">
            <h2>{t("screeningAutoSectionTitle")}</h2>
            <div className="screening-settings-actions">
              <Checkbox
                checked={willHaveKey && autoEnabled}
                disabled={!willHaveKey}
                onChange={(event) => setAutoEnabled(event.target.checked)}
              >
                {t("screeningAutoEnableLabel")}
              </Checkbox>
              {!(settings?.automatic.enabled && settings.automatic.allSpaces === false) && (
                <span className="screening-sub-tag">{t("screeningAutoAllSpacesTag")}</span>
              )}
            </div>
            <p className="screening-form-hint">{t("screeningAutoSwitchLabel")}</p>

            {settings?.automatic.enabled && settings.automatic.allSpaces === false && (
              <Alert type="info" showIcon title={t("screeningAutoLegacyScope")} />
            )}

            {!willHaveKey && <Alert type="info" showIcon title={t("screeningAutoRequiresKey")} />}

            {willHaveKey && (
              <>
                <div className="screening-form-field">
                  <span className="screening-form-label">{t("screeningAutoScopeLabel")}</span>
                  <Radio.Group
                    value={autoScopeMode}
                    onChange={(event) => {
                      const next = event.target.value as "all" | "selected";
                      setAutoScopeMode(next);
                      if (next === "all") setSelectedAgentIds([]);
                    }}
                    options={[
                      { value: "all", label: t("screeningAutoScopeAll") },
                      { value: "selected", label: t("screeningAutoScopeSelected") },
                    ]}
                  />
                </div>

                {autoScopeMode === "selected" && (
                  <div className="screening-form-field">
                    <Select
                      mode="multiple"
                      allowClear
                      showSearch={{ optionFilterProp: "label" }}
                      virtual={false}
                      placeholder={t("screeningFieldAgents")}
                      value={selectedAgentIds}
                      onChange={(values) => setSelectedAgentIds(values)}
                      options={[
                        ...selectableAgentOptions(agentOptions, selectedAgentIds).map((item) => ({
                          value: item.id,
                          label: agentOptionLabel(item, t),
                        })),
                        ...selectedAgentIds
                          .filter((id) => !agentOptions.some((item) => item.id === id))
                          .map((id) => ({ value: id, label: t("agentNameUnavailable") })),
                      ]}
                    />
                  </div>
                )}

                <div className="screening-form-field">
                  <span className="screening-form-label">{t("screeningAutoCostTitle")}</span>
                  {estimating ? (
                    <p className="screening-form-hint">{t("screeningEstimateLoading")}</p>
                  ) : estimate && weeklyRuns > 0 ? (
                    <>
                      <div className="screening-estimate-grid">
                        <div>
                          <small>{t("screeningEstimateMatched")}</small>
                          <strong>{weeklyRuns.toLocaleString(locale)}</strong>
                        </div>
                        <div>
                          <small>{t("screeningEstimateTokens")}</small>
                          <strong>{formatScreeningTokens(estimate.estimatedInputTokens, t)}</strong>
                        </div>
                        <div>
                          <small>{t("screeningEstimateCost")}</small>
                          <strong>{formatScreeningCostUsd(weeklyCost)} / 7d</strong>
                        </div>
                      </div>
                      {estimate.plannedRuns > estimate.maximumRuns && (
                        <p className="screening-form-hint">{t("screeningAutoCostLowerBound")}</p>
                      )}
                      <p className="screening-form-hint">
                        {t(
                          "screeningAutoCostSummary",
                          weeklyRuns.toLocaleString(locale),
                          dailyRuns.toLocaleString(locale),
                          formatScreeningCostUsd(weeklyCost),
                          formatScreeningCostUsd(monthlyCost),
                        )}
                      </p>
                    </>
                  ) : (
                    <p className="screening-form-hint">{t("screeningAutoCostZero")}</p>
                  )}
                </div>
              </>
            )}
          </section>
          <section className="admin-card screening-settings-section">
            <h2>{t("screeningContextTitle")}</h2>
            <div className="screening-settings-actions">
              <span className="screening-sub-tag">
                {t(
                  "screeningContextDefaultSummary",
                  context.default.mode === "summary"
                    ? t("screeningContextSummary")
                    : t("screeningContextFull"),
                  context.default.redact
                    ? t("screeningContextRedacted")
                    : t("screeningContextNotRedacted"),
                  context.default.includeFiles
                    ? t("screeningContextWithFiles")
                    : t("screeningContextNoFiles"),
                )}
              </span>
              {context.agents.length > 0 && (
                <span className="screening-sub-tag">
                  {t("screeningContextOverrides", context.agents.length)}
                </span>
              )}
              <Button
                type="link"
                aria-expanded={editingContext}
                onClick={() => setEditingContext((value) => !value)}
              >
                {editingContext ? t("screeningContextCollapse") : t("screeningContextPerAgent")}
              </Button>
            </div>
            {editingContext && (
              <>
                <Select
                  aria-label={t("screeningContextScope")}
                  value={contextAgent}
                  onChange={setContextAgent}
                  options={[
                    { value: "", label: t("screeningContextDefault") },
                    ...selectableAgentOptions(agentOptions, [
                      contextAgent,
                      ...context.agents.map((entry) => entry.agentDefinitionId),
                    ]).map((item) => ({ value: item.id, label: agentOptionLabel(item, t) })),
                  ]}
                />
                {agentProfile && (
                  <Button
                    size="small"
                    onClick={() =>
                      setContext({
                        ...context,
                        agents: context.agents.filter((entry) => entry !== agentProfile),
                      })
                    }
                  >
                    {t("screeningContextReset")}
                  </Button>
                )}
                <Radio.Group
                  aria-label={t("screeningContextTitle")}
                  value={currentProfile.mode}
                  onChange={(event) => updateProfile({ mode: event.target.value })}
                  options={[
                    { value: "summary", label: t("screeningContextSummary") },
                    { value: "full", label: t("screeningContextFull") },
                  ]}
                />
                <div className="screening-auto-row">
                  <span>{t("screeningContextRedact")}</span>
                  <Switch
                    aria-label={t("screeningContextRedact")}
                    checked={currentProfile.redact}
                    onChange={(redact) => updateProfile({ redact })}
                  />
                </div>
                <div className="screening-auto-row">
                  <span>{t("screeningContextFiles")}</span>
                  <Switch
                    aria-label={t("screeningContextFiles")}
                    checked={currentProfile.includeFiles}
                    onChange={(includeFiles) => updateProfile({ includeFiles })}
                  />
                </div>
              </>
            )}
          </section>
        </div>
      )}
      <Modal
        open={confirmingScope}
        title={t("screeningAutoConfirmTitle")}
        okText={t("screeningAutoConfirmOk")}
        cancelText={t("cancel")}
        onOk={() => void handleSave()}
        onCancel={() => setConfirmingScope(false)}
      >
        <p>{t("screeningAutoConfirmBody")}</p>
      </Modal>
    </main>
  );
}
