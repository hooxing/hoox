import { apiErrorNotice, useAdminNotice } from "./i18n/notice.js";
import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import type {
  PublishSandboxRoutingRequest,
  SandboxControlDto,
  SandboxProfileRevisionDto,
  SaveSandboxProfileRequest,
} from "@hoox/protocol";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AdminControlApi } from "./control-api.js";

type SandboxApi = Pick<
  AdminControlApi,
  "sandboxOverview" | "saveSandboxProfile" | "publishSandboxRouting" | "probeSandboxProfile"
>;
const defaultApi = new AdminControlApi();
const providers = (t: AdminTranslate = zh) =>
  [
    { key: "cube", label: "CubeSandbox" },
    { key: "e2b", label: "E2B" },
    { key: "tencent-ags", label: t("tencentCloudAgs") },
  ] as const;
type ProviderKey = ReturnType<typeof providers>[number]["key"];
type Target = PublishSandboxRoutingRequest["configuration"]["targets"][number];
const fields = (t: AdminTranslate = zh) =>
  [
    ["sessionTtlSeconds", t("exampleTimeOfSurvivalSec"), 1, 86400, 3600],
    ["operationTimeoutMs", t("operationTimeoutMs"), 1000, 600000, 60000],
    ["lifecycleTimeoutMs", t("createAndRestoreTimeoutMs"), 1000, 90000, 90000],
    ["pausedRetentionSeconds", t("pauseRetentionTimeSec"), 0, 2592000, 86400],
  ] as const;

const MIN_BROWSER_MEMORY_MB = 2048;
const DOC_ONLY_TEMPLATE_PATTERN = /(?:^|[/:._-])office-base(?:$|[/:._-])/iu;

function looksLikeDocOnlyTemplate(templateId: string): boolean {
  const trimmed = templateId.trim();
  return (
    trimmed.length > 0 && DOC_ONLY_TEMPLATE_PATTERN.test(trimmed) && !/browser/iu.test(trimmed)
  );
}

function browserProbeFailureText(
  failureCode: "BROWSER_MEMORY_INSUFFICIENT" | "BROWSER_RUNTIME_UNAVAILABLE" | undefined,
  memoryMb: number | undefined,
  t: AdminTranslate = zh,
): string | undefined {
  if (failureCode === "BROWSER_MEMORY_INSUFFICIENT") {
    return memoryMb !== undefined
      ? t("insufficientMemoryActuallyMibMib", memoryMb, MIN_BROWSER_MEMORY_MB)
      : t("insufficientMemoryNeedAqxMib", MIN_BROWSER_MEMORY_MB);
  }
  if (failureCode === "BROWSER_RUNTIME_UNAVAILABLE") {
    return t("missingAgentBrowserChromium");
  }
  return undefined;
}

function renderBrowserStatus(
  selected: SandboxProfileRevisionDto | undefined,
  t: AdminTranslate = zh,
) {
  if (!selected) return <span className="sandbox-browser-sub">—</span>;
  const browserTemplateId = selected.configuration.policy.browserTemplateId;
  if (!browserTemplateId) {
    return <span className="sandbox-browser-badge is-muted">{t("documentVersionOnly")}</span>;
  }
  const probe = selected.browserProbe;
  const templateHint =
    browserTemplateId === selected.configuration.policy.templateId
      ? t("reuseDefaultTemplate")
      : t("template", browserTemplateId);
  if (selected.probeStatus === "healthy" && probe?.ready) {
    return (
      <div className="sandbox-browser-cell">
        <span className="sandbox-browser-badge is-ready">
          {t("browserReady")}
          {probe.memoryMb !== undefined ? ` · ${probe.memoryMb} MiB` : ""}
        </span>
        <span className="sandbox-browser-sub">{templateHint}</span>
      </div>
    );
  }
  if (selected.probeStatus === "failed") {
    const failureText = browserProbeFailureText(probe?.failureCode, probe?.memoryMb, t);
    return (
      <div className="sandbox-browser-cell">
        <span className="sandbox-browser-badge is-error">
          {failureText ?? t("browserVerificationFailed")}
        </span>
        <span className="sandbox-browser-sub">{templateHint}</span>
      </div>
    );
  }
  return (
    <div className="sandbox-browser-cell">
      <span className="sandbox-browser-badge is-pending">{t("browserToBeDetected")}</span>
      <span className="sandbox-browser-sub">{templateHint}</span>
    </div>
  );
}

export function SandboxConfigurationPanel({ api = defaultApi }: { api?: SandboxApi }) {
  const { t } = useAdminCopy();
  const [data, setData] = useState<SandboxControlDto>();
  const [providerKey, setProviderKey] = useState<ProviderKey>("tencent-ags");
  const [targets, setTargets] = useState<Target[]>([]);
  const [mode, setMode] = useState<"single" | "weighted">("single");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useAdminNotice("");
  const [browserTemplateEdits, setBrowserTemplateEdits] = useState<
    Readonly<Record<string, string>>
  >({});
  const formRef = useRef<HTMLFormElement>(null);
  const refresh = useCallback(
    async (preserveRouting = false) => {
      const next = await api.sandboxOverview();
      setData(next);
      if (!preserveRouting) {
        setTargets(next.routing?.targets ?? []);
        setMode(next.routing?.mode ?? "single");
      }
    },
    [api],
  );
  const fail = useCallback((reason: unknown) => setError(apiErrorNotice(reason)), [setError]);
  useEffect(() => {
    let active = true;
    void api.sandboxOverview().then(
      (next) => {
        if (active) {
          setData(next);
          setTargets(next.routing?.targets ?? []);
          setMode(next.routing?.mode ?? "single");
        }
      },
      (reason) => {
        if (active) fail(reason);
      },
    );
    return () => {
      active = false;
    };
  }, [api, fail]);
  const latest = data?.profiles.find((item) => item.configuration.providerKey === providerKey);
  const configured = latest?.configuration;
  const profileFormKey = `${providerKey}-${latest?.revision ?? 0}`;
  const browserTemplateDraft =
    browserTemplateEdits[profileFormKey] ?? configured?.policy.browserTemplateId ?? "";
  const setBrowserTemplateDraft = (nextValue: string) =>
    setBrowserTemplateEdits((previous) => ({ ...previous, [profileFormKey]: nextValue }));
  const browserTemplateLooksDocOnly = looksLikeDocOnlyTemplate(browserTemplateDraft);
  const perform = async (operation: () => Promise<string>, preserveRouting = false) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await operation();
      await refresh(preserveRouting);
      setMessage(result);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };
  const copyDefaultTemplateToBrowser = () => {
    const form = formRef.current;
    if (!form) return;
    const defaultInput = form.elements.namedItem("templateId") as HTMLInputElement | null;
    const browserInput = form.elements.namedItem("browserTemplateId") as HTMLInputElement | null;
    if (!defaultInput || !browserInput) return;
    const value = defaultInput.value.trim();
    browserInput.value = value;
    setBrowserTemplateDraft(value);
    browserInput.focus();
  };
  const clearBrowserTemplate = () => {
    const form = formRef.current;
    if (!form) return;
    const browserInput = form.elements.namedItem("browserTemplateId") as HTMLInputElement | null;
    if (!browserInput) return;
    browserInput.value = "";
    setBrowserTemplateDraft("");
    browserInput.focus();
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data) return;
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    const apiKey = String(form.get("apiKey") ?? "");
    const browserTemplateId = text("browserTemplateId");
    const policy = {
      templateId: text("templateId"),
      ...(browserTemplateId ? { browserTemplateId } : {}),
      sessionTtlSeconds: Number(form.get("sessionTtlSeconds")),
      operationTimeoutMs: Number(form.get("operationTimeoutMs")),
      lifecycleTimeoutMs: Number(form.get("lifecycleTimeoutMs")),
      pausedRetentionSeconds: Number(form.get("pausedRetentionSeconds")),
      idleAction: text("idleAction") === "kill" ? ("kill" as const) : ("pause" as const),
    };
    const input: SaveSandboxProfileRequest = {
      expectedGeneration: data.generation,
      configuration: {
        providerKey,
        displayName: text("displayName"),
        endpoint: text("endpoint"),
        ...(providerKey === "cube" && text("proxyHost")
          ? {
              cubeProxy: {
                host: text("proxyHost"),
                port: Number(form.get("proxyPort")),
                scheme: text("proxyScheme") === "https" ? ("https" as const) : ("http" as const),
              },
            }
          : {}),
        policy,
      },
      ...(apiKey
        ? { apiKey }
        : latest?.configuration.credentialConfigured
          ? { reuseCredentialFromRevision: latest.revision }
          : {}),
    };
    void perform(async () => {
      await api.saveSandboxProfile(input);
      return browserTemplateId
        ? t("configureSavedIncludingBrowserTemplates")
        : t("theConfigurationIsSavedAfter");
    });
  };
  const targetHealthy = (target: Target) =>
    data?.profiles.some(
      (item) =>
        item.configuration.providerKey === target.providerKey &&
        item.revision === target.profileRevision &&
        item.probeStatus === "healthy",
    ) === true;
  return (
    <div className="admin-page sandbox-configuration">
      <header className="admin-page-head">
        <div>
          <h1>{t("sandboxes")}</h1>
          <p className="admin-head-meta">{t("setsProvidersDistributionMethodsAnd")}</p>
        </div>
        <div className="admin-head-actions">
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => void perform(async () => t("cannotInitialiseEvolutionSMail2"))}
          >
            {t("refresh")}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={
              !data ||
              busy ||
              targets.length === 0 ||
              !targets.every(targetHealthy) ||
              targets.some(
                (target) =>
                  !Number.isInteger(target.weight) || target.weight < 1 || target.weight > 1000,
              )
            }
            onClick={() => {
              if (!data) return;
              void perform(async () => {
                await api.publishSandboxRouting({
                  expectedGeneration: data.generation,
                  configuration: { mode, targets },
                });
                return t("theAllocationConfigurationIsIn");
              });
            }}
          >
            {t("applyAllocations")}
          </button>
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data ? (
        <p>{error ? t("somethingWentWrongPleaseTry23") : t("readingSandboxConfiguration")}</p>
      ) : (
        <>
          <section className="control-panel" aria-label={t("sandboxDistribution")}>
            <h2 className="admin-section-title">{t("newCaseAllocation")}</h2>
            <p>
              {data.routing ? t("sessionsContinueToUseThe") : t("theBackofficeConfigurationHasNot")}
            </p>
            <fieldset disabled={busy}>
              <label>
                {t("distribution")}
                <select
                  aria-label={t("distribution")}
                  value={mode}
                  onChange={(event) => {
                    const next = event.target.value === "single" ? "single" : "weighted";
                    setMode(next);
                    if (next === "single") setTargets(targets.slice(0, 1));
                  }}
                >
                  <option value="single">{t("singleVendor")}</option>
                  <option value="weighted">{t("distributionByWeight")}</option>
                </select>
              </label>
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>{t("participationInDistribution")}</th>
                      <th>{t("vendors")}</th>
                      <th>{t("useConfiguration")}</th>
                      <th>{t("browserSupport")}</th>
                      <th>{t("weight")}</th>
                      <th>{t("authentication")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {providers(t).map((provider) => {
                      const versions = data.profiles.filter(
                        (item) => item.configuration.providerKey === provider.key,
                      );
                      const target = targets.find((item) => item.providerKey === provider.key);
                      const selected =
                        versions.find((item) => item.revision === target?.profileRevision) ??
                        versions[0];
                      return (
                        <tr key={provider.key}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={t("enable2", provider.label)}
                              checked={target !== undefined}
                              disabled={!selected}
                              onChange={(event) => {
                                if (!selected) return;
                                const rest = targets.filter(
                                  (item) => item.providerKey !== provider.key,
                                );
                                setTargets(
                                  event.target.checked
                                    ? [
                                        ...(mode === "single" ? [] : rest),
                                        {
                                          providerKey: provider.key,
                                          profileRevision: selected.revision,
                                          weight: 1,
                                        },
                                      ]
                                    : rest,
                                );
                              }}
                            />
                          </td>
                          <td>
                            <strong>{provider.label}</strong>
                            <small className="sandbox-browser-sub">
                              {selected?.configuration.policy.templateId}
                            </small>
                          </td>
                          <td>
                            {selected ? (
                              <select
                                aria-label={t("configurationVersion", provider.label)}
                                value={selected.revision}
                                onChange={(event) =>
                                  setTargets(
                                    targets.map((item) =>
                                      item.providerKey === provider.key
                                        ? { ...item, profileRevision: Number(event.target.value) }
                                        : item,
                                    ),
                                  )
                                }
                                disabled={!target}
                              >
                                {versions.map((version) => (
                                  <option key={version.revision} value={version.revision}>
                                    {t("version8", version.revision)}
                                    {version.configuration.policy.browserTemplateId
                                      ? t("includingBrowsers")
                                      : ""}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              t("notConfigured")
                            )}
                          </td>
                          <td>{renderBrowserStatus(selected, t)}</td>
                          <td>
                            <input
                              aria-label={t("weight2", provider.label)}
                              type="number"
                              min={1}
                              max={1000}
                              value={target?.weight ?? 1}
                              disabled={!target || mode === "single"}
                              onChange={(event) =>
                                setTargets(
                                  targets.map((item) =>
                                    item.providerKey === provider.key
                                      ? { ...item, weight: Number(event.target.value) }
                                      : item,
                                  ),
                                )
                              }
                            />
                          </td>
                          <td>
                            {selected && (
                              <>
                                <span
                                  className={`sandbox-browser-badge ${selected.probeStatus === "failed" ? "is-error" : "is-muted"}`}
                                >
                                  {selected.probeStatus === "healthy"
                                    ? t("through2")
                                    : selected.probeStatus === "failed"
                                      ? t("failed")
                                      : t("toBeVerified")}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void perform(async () => {
                                      const result = await api.probeSandboxProfile(
                                        provider.key,
                                        selected.revision,
                                      );
                                      if (result.healthy) {
                                        if (result.browserProbe?.ready) {
                                          const memoryText =
                                            result.browserProbe.memoryMb !== undefined
                                              ? t("liveMemoryMib", result.browserProbe.memoryMb)
                                              : "";
                                          return t(
                                            "connectionTestsPassBrowserReady",
                                            memoryText,
                                            (result.durationMs / 1000).toFixed(1),
                                          );
                                        }
                                        return t(
                                          "connectionTestPassedTimeConsuming",
                                          (result.durationMs / 1000).toFixed(1),
                                        );
                                      }
                                      if (
                                        result.browserProbe?.failureCode ===
                                        "BROWSER_MEMORY_INSUFFICIENT"
                                      ) {
                                        const measured = result.browserProbe.memoryMb ?? 0;
                                        return t(
                                          "browserTemplateMemoryCheckFailed",
                                          measured,
                                          MIN_BROWSER_MEMORY_MB,
                                        );
                                      }
                                      if (
                                        result.browserProbe?.failureCode ===
                                        "BROWSER_RUNTIME_UNAVAILABLE"
                                      ) {
                                        return t("browserTemplateVerificationFailedAvailable");
                                      }
                                      return t("somethingWentWrongPleaseTry24");
                                    }, true)
                                  }
                                >
                                  {t("validateConnections")}
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p>{t("allocatingAffectsOnlyNewExamples")}</p>
            </fieldset>
          </section>
          <section className="control-panel" aria-label={t("vendorOperationsStrategy")}>
            <details>
              <summary>{t("vendorConfiguration")}</summary>
              <label>
                {t("vendors")}
                <select
                  aria-label={t("editVendors")}
                  value={providerKey}
                  disabled={busy}
                  onChange={(event) => setProviderKey(event.target.value as ProviderKey)}
                >
                  {providers(t).map((provider) => (
                    <option key={provider.key} value={provider.key}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>
              <form ref={formRef} key={profileFormKey} onSubmit={save}>
                <fieldset disabled={busy}>
                  <div className="form-grid">
                    <label>
                      {t("name")}
                      <input
                        name="displayName"
                        required
                        maxLength={120}
                        defaultValue={
                          configured?.displayName ??
                          providers(t).find((provider) => provider.key === providerKey)?.label
                        }
                      />
                    </label>
                    <label>
                      {providerKey === "cube" ? t("serviceAddress") : t("serviceDomainName")}
                      <input
                        name="endpoint"
                        required
                        maxLength={2048}
                        defaultValue={configured?.endpoint ?? ""}
                        placeholder={
                          providerKey === "cube"
                            ? "https://sandbox.example.test"
                            : "sandbox.example.test"
                        }
                      />
                    </label>
                    <label>
                      API Key
                      <input
                        name="apiKey"
                        type="password"
                        autoComplete="new-password"
                        placeholder={
                          configured?.credentialConfigured
                            ? t("configuredLeaveEmpty")
                            : t("enterTheProviderKey")
                        }
                        required={providerKey !== "cube" && !configured?.credentialConfigured}
                      />
                    </label>
                    <label>
                      {t("templates")}
                      <input
                        name="templateId"
                        required
                        maxLength={255}
                        defaultValue={configured?.policy.templateId ?? ""}
                        placeholder={t("forExampleHooxOfficeBase")}
                      />
                    </label>
                    {fields(t).map(([name, label, min, max, fallback]) => (
                      <label key={name}>
                        {label}
                        <input
                          name={name}
                          type="number"
                          min={min}
                          max={max}
                          required
                          defaultValue={configured?.policy[name] ?? fallback}
                        />
                      </label>
                    ))}
                    {providerKey === "cube" && (
                      <>
                        <label>
                          {t("proxyHostOptional")}
                          <input
                            name="proxyHost"
                            maxLength={253}
                            defaultValue={configured?.cubeProxy?.host ?? ""}
                            placeholder="proxy.example.test"
                          />
                        </label>
                        <label>
                          {t("proxyPort")}
                          <input
                            name="proxyPort"
                            type="number"
                            min={1}
                            max={65535}
                            defaultValue={configured?.cubeProxy?.port ?? 80}
                          />
                        </label>
                        <label>
                          {t("agencyAgreement")}
                          <select
                            name="proxyScheme"
                            defaultValue={configured?.cubeProxy?.scheme ?? "http"}
                          >
                            <option value="http">HTTP</option>
                            <option value="https">HTTPS</option>
                          </select>
                        </label>
                      </>
                    )}
                    <label>
                      {t("freePolicyAfterTheMission")}
                      <select
                        name="idleAction"
                        defaultValue={configured?.policy.idleAction ?? "pause"}
                      >
                        <option value="pause">{t("suspendedFollowUpMissionResumed")}</option>
                        <option value="kill">{t("destructionFollowUpTaskRe")}</option>
                      </select>
                    </label>
                  </div>
                  <div className="sandbox-browser-section">
                    <div className="sandbox-browser-section-head">
                      <div>
                        <strong>{t("browserTemplateOptional")}</strong>
                        <p>
                          {t("ifYouEnableBrowserAbility")}
                          <code>agent-browser</code>
                          {t("withNoInterfaceChromiumIf", " ")}
                        </p>
                      </div>
                      <span className="sandbox-browser-requirement-pill">{t("minimumRamGib")}</span>
                    </div>
                    <div className="sandbox-browser-input-row">
                      <label>
                        {t("browserTemplateId")}
                        <input
                          name="browserTemplateId"
                          maxLength={255}
                          defaultValue={configured?.policy.browserTemplateId ?? ""}
                          onChange={(event) => setBrowserTemplateDraft(event.target.value)}
                          placeholder={t("leaveEmptyToSupportOnly")}
                        />
                      </label>
                      <div className="sandbox-browser-quick-actions">
                        <button type="button" onClick={copyDefaultTemplateToBrowser}>
                          {t("reuseDefaultTemplate")}
                        </button>
                        <button type="button" onClick={clearBrowserTemplate}>
                          {t("clear")}
                        </button>
                      </div>
                    </div>
                    {browserTemplateLooksDocOnly && (
                      <p className="sandbox-browser-template-warning" role="note">
                        {t("theCurrentlyFilledTemplateName", browserTemplateDraft.trim())}
                        <code>hoox-office-base</code>
                        {t("withoutBrowserSuggestedFor", " ")}
                        <code>hoox-office-browser</code>
                        {t("orOtherPreLoading")}
                        <code>agent-browser</code>
                        {t("browserTemplateFor", " ")}
                      </p>
                    )}
                    <ul className="sandbox-browser-checklist">
                      <li>{t("memorySpecificationAtLeastMib")}</li>
                      <li>{t("mirrorPreset")}</li>
                      <li>{t("automaticallyAuthenticateMemoryAndReal")}</li>
                    </ul>
                  </div>
                  <p>{t("savesWillGenerateANew")}</p>
                  <button className="quiet-button" type="submit">
                    {t("saveConfiguration")}
                  </button>
                </fieldset>
              </form>
            </details>
          </section>
        </>
      )}
    </div>
  );
}
