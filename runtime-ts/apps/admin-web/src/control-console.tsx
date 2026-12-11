import { Identifier } from "./identifier.js";
import { adminNotice, useAdminNotice, apiErrorNotice } from "./i18n/notice.js";
import { localeOf, legacy, type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { adminRuntimeTools } from "./runtime-tool-catalog.js";
import { PageAction, PageActionTarget, PlatformDate } from "./platform-page.js";
import type {
  AdminControlOverviewDto,
  ControlAuditEventDto,
  ModelProviderRevisionDto,
  RuntimeSettingsConfigurationDto,
  RuntimeToolName,
} from "@hoox/protocol";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminControlApi, type AdminControlApiContract } from "./control-api.js";
import { IdentityConfigurationPanel } from "./identity-configuration-panel.js";
import { displayedProviderKey } from "./model-config-helpers.js";
import { ModelConfigWorkspace } from "./model-config-workspace.js";
import {
  AgentMetricsDashboard,
  ControlDataUnavailable,
  OperationsDashboard,
  UserManagementWorkspace,
} from "./operations-console.js";
import { listLocalPiModelCatalogProviders } from "./pi-model-catalog.js";

export type ControlView =
  | "overview"
  | "analytics"
  | "users"
  | "identity"
  | "models"
  | "memory"
  | "settings"
  | "audits";
const defaultControlApi = new AdminControlApi();

const controlHeadings = (t: AdminTranslate = zh) =>
  ({
    overview: [t("overview2"), t("viewTheUseOfThe")],
    analytics: [t("analytics"), t("checkAccountsDialogueAndRunning")],
    users: [t("users"), t("findsTheAccountNumberBy")],
    memory: [t("memory2"), t("configureLongTermMemoriesUsed")],
    settings: [t("runtimeSettings"), t("managementTasksAreCombinedTool")],
    audits: [t("auditLog"), t("viewsTheOperatorResultAnd")],
    identity: [t("identityAndSignIn"), t("managesUserRegistrationAndLogin")],
  }) as const;

function number(form: FormData, key: string): number {
  return Number(form.get(key));
}

function value(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}

const auditActionLabels = (t: AdminTranslate = zh) =>
  ({
    create_draft: t("saveConfiguration"),
    probe: t("testConnections"),
    publish: t("useConfiguration"),
    rollback: t("restoreConfiguration"),
  }) as const;

function AuditTrail({
  items,
  onOpenAll,
}: {
  readonly items: readonly ControlAuditEventDto[];
  readonly onOpenAll?: (() => void) | undefined;
}) {
  const { t } = useAdminCopy();
  return (
    <section className="admin-card platform-audit" aria-label={t("configurationAudit")}>
      <div className="admin-card-head">
        <div>
          <h2>{onOpenAll ? t("recentConfigurationChanges") : t("configureChangeRecord")}</h2>
        </div>
        <div className="panel-heading-actions">
          {onOpenAll !== undefined && (
            <button type="button" className="quiet-button" onClick={onOpenAll}>
              {t("viewAllOperationsAudits")}
            </button>
          )}
          <span className="count">{items.length.toLocaleString(localeOf(t))}</span>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="empty-state">{t("noConfigurationChangesRecorded")}</p>
      ) : (
        <div className="audit-list">
          {items.map((item) => (
            <article key={item.auditId}>
              <span className="audit-change">
                <strong>
                  {auditActionLabels(t)[item.action]} · {displayedProviderKey(item.objectKey, t)}
                </strong>
                {item.reason && <small>{item.reason}</small>}
              </span>
              <span>
                <Identifier value={item.actorUserId} />
              </span>
              <span className={`audit-outcome ${item.outcome}`}>
                {item.outcome === "succeeded" ? t("succeeded") : t("failed")}
              </span>
              <PlatformDate value={item.createdAt} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Overview({
  value: overview,
  onNavigate,
}: {
  readonly value: AdminControlOverviewDto;
  readonly onNavigate?: ((path: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const stats = overview.statistics;
  const cards = [
    [t("cumulativeUsers"), stats.users.total],
    [t("cumulativeDialogue"), stats.conversations.total],
    [t("hourRunningSuccessfully"), stats.runs.succeeded24h],
    [t("hourFailedToRun"), stats.runs.failed24h],
  ] as const;
  const activeModelText =
    overview.activeModel === undefined
      ? t("managedByDeploymentConfiguration")
      : `${overview.activeModel.configuration.displayName} / ${overview.activeModel.configuration.defaultModelId}`;
  const activeMemoryText =
    overview.activeMemory === undefined && overview.activeModel === undefined
      ? t("managedByDeploymentConfiguration")
      : overview.activeMemory?.configuration.enabled
        ? overview.activeMemory.configuration.displayName
        : t("disabled");
  const activeSandboxText =
    stats.sandboxes.active > 0
      ? t("activeInstance", stats.sandboxes.active.toLocaleString(localeOf(t)))
      : t("manageRoutePolicy");

  return (
    <>
      <section
        className="statistics-grid platform-statistics"
        aria-label={t("operationalStatistics")}
      >
        {cards.map(([label, count]) => (
          <article key={label}>
            <span>{label}</span>
            <strong>{count.toLocaleString(localeOf(t))}</strong>
          </article>
        ))}
      </section>
      <section
        className="control-panel overview-ops-bar"
        aria-label={t("currentEffectiveConfiguration")}
      >
        <h2>{t("currentEffectiveConfiguration")}</h2>
        <div className="overview-ops-stack">
          <button
            type="button"
            className="overview-stack-chip"
            onClick={() => onNavigate?.("/models")}
          >
            <span>{t("defaultModel")}</span>
            <strong>{activeModelText}</strong>
            <span className="overview-chip-arrow" aria-hidden="true">
              →
            </span>
          </button>
          <button
            type="button"
            className="overview-stack-chip"
            onClick={() => onNavigate?.("/memory")}
          >
            <span>{t("memoryServices")}</span>
            <strong>{activeMemoryText}</strong>
            <span className="overview-chip-arrow" aria-hidden="true">
              →
            </span>
          </button>
          <button
            type="button"
            className="overview-stack-chip"
            onClick={() => onNavigate?.("/sandboxes")}
          >
            <span>{t("sandboxService")}</span>
            <strong>{activeSandboxText}</strong>
            <span className="overview-chip-arrow" aria-hidden="true">
              →
            </span>
          </button>
        </div>
      </section>
    </>
  );
}

function deploymentState(
  settings: AdminControlOverviewDto["deploymentSettings"],
  key: string,
): "configured" | "missing" | "unknown" {
  const setting = settings.find((candidate) => candidate.key === key);
  return setting === undefined ? "unknown" : setting.configured ? "configured" : "missing";
}

function MemoryProviderWorkspace({
  onSave,
  busy,
  deploymentSettings,
  activeMemory,
  available,
}: {
  readonly onSave: (form: FormData) => Promise<void>;
  readonly busy: boolean;
  readonly deploymentSettings: AdminControlOverviewDto["deploymentSettings"];
  readonly activeMemory: AdminControlOverviewDto["activeMemory"];
  readonly available: boolean;
}) {
  const { t } = useAdminCopy();
  const [validationError, setValidationError] = useAdminNotice("");
  const configuration = activeMemory?.configuration;
  const enabled = configuration?.enabled ?? false;
  const ready =
    configuration?.apiSecretRef === "managed:memory-api" ||
    ["MEM0_API_KEY", "MEM0_SCOPE_HMAC_KEY"].every(
      (key) => deploymentState(deploymentSettings, key) === "configured",
    );
  return (
    <div className="memory-provider-workspace">
      <section className="memory-provider-hero">
        <div>
          <h2 className="admin-section-title">{t("longTermMemory")}</h2>
          <p>{t("keepsTheFollowUpDialogue")}</p>
        </div>
        <span className={`memory-active-state ${enabled ? "active" : "inactive"}`}>
          {!available ? t("statusUnknown") : enabled ? t("on") : t("off")}
        </span>
      </section>
      <form
        key={activeMemory?.revision ?? "initial"}
        id="memory-settings-form"
        className="control-form memory-control-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!available || busy) return;
          const form = new FormData(event.currentTarget);
          if (form.get("enabled") === "on" && !ready && !value(form, "apiKey")) {
            setValidationError(adminNotice("pleaseEnterMem0ApiKey"));
            return;
          }
          setValidationError("");
          void onSave(form);
        }}
      >
        <fieldset
          className="control-form wide memory-configuration-fields"
          disabled={busy || !available}
        >
          <label className="checkbox wide">
            <input name="enabled" type="checkbox" defaultChecked={enabled} />
            {t("startLongTermMemory")}
          </label>
          <p className="wide boundary-note">
            {ready ? t("keyIsConfiguredLeavingThe") : t("enterMem0ApiKeyTo")}
          </p>
          <label className="wide">
            Mem0 API Key
            <input
              name="apiKey"
              type="password"
              autoComplete="new-password"
              maxLength={8192}
              onChange={() => setValidationError("")}
              placeholder={ready ? t("leaveEmptyToKeepExisting") : t("enterMem0ApiKey")}
            />
            <small>{t("keyEncryptionSavesSavesAnd")}</small>
          </label>
          {validationError && (
            <p role="alert" className="wide">
              {validationError}
            </p>
          )}
          <details className="wide memory-connection-settings">
            <summary>{t("serviceConnectionSettings")}</summary>
            <div className="control-form">
              <label>
                {t("displayName")}
                <input
                  name="displayName"
                  required
                  defaultValue={configuration?.displayName ?? "Mem0 Platform"}
                />
              </label>
              <label className="wide">
                {t("serviceAddress")}
                <input
                  name="baseUrl"
                  required
                  type="url"
                  defaultValue={configuration?.baseUrl ?? "https://api.mem0.ai/"}
                />
              </label>
              <label>
                {t("requestTimeoutMs")}
                <input
                  name="requestTimeoutMs"
                  type="number"
                  min="100"
                  max="120000"
                  required
                  defaultValue={configuration?.requestTimeoutMs ?? 10000}
                />
              </label>
            </div>
          </details>
          <PageAction>
            <button
              form="memory-settings-form"
              type="submit"
              className="primary-button"
              disabled={busy || !available}
            >
              {busy ? t("saving") : t("saveAndApply")}
            </button>
          </PageAction>
        </fieldset>
      </form>
    </div>
  );
}

const runtimeSettingFields = (t: AdminTranslate = zh) =>
  [
    ["workerMaxConcurrentRuns", t("numberOfTasksRunningSimultaneously"), 1, 100, 20],
    ["userMaxConcurrentRunsPerTenant", t("numberOfJobsPerUser"), 1, 100, 2],
    ["compactionSoftLimitPercent", t("contextShareOfInitialCompression"), 50, 95, 80],
    ["compactionTargetPercent", t("targetRatioAfterCompression"), 20, 90, 55],
    ["compactionRecentUserTokens", t("keepRecentUserContentToken"), 1, 1000000, 4096],
    ["compactionMaxOutputTokens", t("compressedSummaryMaximumLengthToken"), 128, 1000000, 4096],
    ["compactionTimeoutMs", t("compressRequestTimeoutMs"), 1000, 600000, 60000],
  ] as const;

const runtimeToolGroups = (t: AdminTranslate = zh) => [
  ...new Set(adminRuntimeTools(t).map((tool) => tool.group)),
];

function RuntimeToolSelection({
  enabledTools,
}: {
  readonly enabledTools: readonly RuntimeToolName[] | undefined;
}) {
  const { t } = useAdminCopy();
  // 表单按配置 revision 重挂载；保存失败不会重置尚未保存的勾选。
  const [selected, setSelected] = useState(
    () => new Set(enabledTools ?? adminRuntimeTools(t).map((tool) => tool.name)),
  );
  return (
    <section className="runtime-tool-selection" aria-labelledby="runtime-tools-heading">
      <div className="runtime-tool-heading">
        <h3 id="runtime-tools-heading">{t("availableTools")}</h3>
        <div className="runtime-tool-actions">
          <button
            type="button"
            className="quiet-button"
            onClick={() => setSelected(new Set(adminRuntimeTools(t).map((tool) => tool.name)))}
          >
            {t("selectAll")}
          </button>
          <button type="button" className="quiet-button" onClick={() => setSelected(new Set())}>
            {t("closeAll")}
          </button>
        </div>
      </div>
      <p id="runtime-tools-description" className="runtime-tool-description">
        {t("theNormalModeSharesThis")}
      </p>
      <p className="runtime-tool-description">{t("toolSelectionIsNotA")}</p>
      <div className="runtime-tool-groups" aria-describedby="runtime-tools-description">
        {runtimeToolGroups(t).map((group) => (
          <fieldset key={group} className="runtime-tool-group">
            <legend>
              {group === legacy("filesAndCommands")
                ? t("filesAndCommands")
                : group === legacy("tasksAndDelivery")
                  ? t("tasksAndDelivery")
                  : t("agentCollaboration")}
            </legend>
            <div className="runtime-tool-options">
              {adminRuntimeTools(t)
                .filter((tool) => tool.group === group)
                .map((tool) => (
                  <label key={tool.name} className="runtime-tool-option">
                    <input
                      type="checkbox"
                      name="enabledTools"
                      value={tool.name}
                      checked={selected.has(tool.name)}
                      aria-describedby={`runtime-tool-description-${tool.name}`}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setSelected((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(tool.name);
                          else next.delete(tool.name);
                          return next;
                        });
                      }}
                    />
                    <span className="runtime-tool-content">
                      <span className="runtime-tool-name">
                        <strong>{tool.label}</strong>
                        <code>{tool.name}</code>
                      </span>
                      <small id={`runtime-tool-description-${tool.name}`}>{tool.description}</small>
                    </span>
                  </label>
                ))}
            </div>
          </fieldset>
        ))}
      </div>
    </section>
  );
}

function RuntimeSettingsWorkspace({
  overview,
  models,
  busy,
  onSave,
}: {
  readonly models: readonly ModelProviderRevisionDto[];
  readonly overview: AdminControlOverviewDto | undefined;
  readonly busy: boolean;
  readonly onSave: (form: FormData) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const configuration = overview?.activeRuntimeSettings?.configuration;
  const selectedTitle = configuration?.titleGeneration;
  const titleProviders = models.filter(
    (item) =>
      item.configuration.credentialConfigured &&
      (!models.some(
        (candidate) =>
          candidate.configuration.providerKey === item.configuration.providerKey &&
          candidate.revision > item.revision,
      ) ||
        (selectedTitle?.enabled &&
          selectedTitle.providerKey === item.configuration.providerKey &&
          selectedTitle.providerRevision === item.revision)),
  );

  return (
    <section className="control-panel">
      <h2 className="admin-section-title">{t("mandateImplementation")}</h2>
      <p>{t("thereIsNoNeedTo")}</p>
      {overview !== undefined && configuration === undefined && (
        <p>{t("backgroundSettingsHaveNotBeen")}</p>
      )}
      <form
        key={overview?.activeRuntimeSettings?.revision ?? "defaults"}
        id="runtime-settings-form"
        className="control-form runtime-settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(new FormData(event.currentTarget));
        }}
      >
        <input type="hidden" name="expectedGeneration" value={overview?.generation ?? 0} />
        <fieldset disabled={busy || overview === undefined}>
          <label htmlFor="runtime-tool-calling-mode">{t("toolCallMode")}</label>
          <select
            id="runtime-tool-calling-mode"
            name="toolCallingMode"
            aria-describedby="runtime-tool-calling-mode-description"
            defaultValue={configuration?.toolCallingMode ?? "native"}
          >
            <option value="native">{t("normalMode")}</option>
            <option value="ptc">{t("ptcModeExpert")}</option>
          </select>
          <p id="runtime-tool-calling-mode-description">{t("atTheStartOfThe")}</p>

          <div className="form-grid">
            {runtimeSettingFields(t)
              .slice(0, 2)
              .map(([name, label, min, max, fallback]) => (
                <label key={name}>
                  {label}
                  <input
                    name={name}
                    type="number"
                    min={min}
                    max={max}
                    required
                    defaultValue={configuration?.[name] ?? fallback}
                  />
                </label>
              ))}
          </div>
          <label htmlFor="runtime-title-model">{t("sessionTitleModel")}</label>
          <select
            key={
              selectedTitle?.enabled !== true ||
              titleProviders.some(
                (item) =>
                  item.configuration.providerKey === selectedTitle.providerKey &&
                  item.revision === selectedTitle.providerRevision &&
                  item.configuration.models.some(
                    (model) =>
                      model.id === selectedTitle.modelId && model.enabled && model.maxTokens >= 32,
                  ),
              )
                ? "loaded"
                : "pending"
            }
            id="runtime-title-model"
            name="titleGeneration"
            defaultValue={
              configuration?.titleGeneration === undefined
                ? "deployment"
                : configuration.titleGeneration.enabled
                  ? JSON.stringify(configuration.titleGeneration)
                  : "disabled"
            }
          >
            <option value="deployment">{t("unconfiguratedToContinueIfDeployed")}</option>
            <option value="disabled">{t("closeAutoheadsUseDefaultCaptions")}</option>
            {titleProviders.map((item) => {
              const selectable = item.configuration.models.filter(
                (model) => model.enabled && model.maxTokens >= 32,
              );
              if (selectable.length === 0) return null;
              return (
                <optgroup
                  key={`${item.configuration.providerKey}:${item.revision}`}
                  label={item.configuration.displayName}
                >
                  {selectable.map((model) => (
                    <option
                      key={`${item.configuration.providerKey}:${item.revision}:${model.id}`}
                      value={JSON.stringify({
                        enabled: true,
                        providerKey: item.configuration.providerKey,
                        providerRevision: item.revision,
                        modelId: model.id,
                      })}
                    >
                      {item.configuration.displayName} · {model.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <p>{t("youCanSelectALow")}</p>
          <details>
            <summary>{t("toolPermissions")}</summary>
            <RuntimeToolSelection enabledTools={configuration?.enabledTools} />
          </details>
          <details>
            <summary>{t("contextCompressionSettings")}</summary>
            <label className="runtime-tool-option">
              <input
                type="checkbox"
                name="compactionEnabled"
                defaultChecked={configuration?.compactionEnabled ?? true}
              />
              {t("enableAutomaticContextCompressionDeployment")}
            </label>
            <div className="form-grid">
              {runtimeSettingFields(t)
                .slice(2)
                .map(([name, label, min, max, fallback]) => (
                  <label key={name}>
                    {label}
                    <input
                      name={name}
                      type="number"
                      min={min}
                      max={max}
                      required
                      defaultValue={configuration?.[name] ?? fallback}
                    />
                  </label>
                ))}
            </div>
          </details>
          <PageAction>
            <button
              type="submit"
              form="runtime-settings-form"
              className="primary-button"
              disabled={busy || overview === undefined}
            >
              {busy ? t("saving") : t("saveAndApply")}
            </button>
          </PageAction>
        </fieldset>
      </form>
    </section>
  );
}

const localPiModelCatalogProviders = listLocalPiModelCatalogProviders();
const emptyModelProviders: readonly ModelProviderRevisionDto[] = [];

const controlQueryKeys = {
  overview: ["admin-control", "overview"] as const,
  modelProviders: ["admin-control", "model-providers"] as const,
  audits: (limit?: number) =>
    limit === undefined
      ? (["admin-control", "audits"] as const)
      : (["admin-control", "audits", limit] as const),
  modelCatalogProviders: ["admin-control", "model-catalog-providers"] as const,
  users: (query?: string) =>
    query === undefined
      ? (["admin-control", "users"] as const)
      : (["admin-control", "users", query] as const),
  identity: ["admin-control", "identity"] as const,
};

export function AdminControlConsole(props: {
  readonly view: ControlView;
  readonly api?: AdminControlApiContract;
  readonly onNavigate?: ((path: string) => void) | undefined;
}) {
  // 按 view 隔离挂载边界：同级路由切换时重建 useQuery observer，使过期或曾失败的共享查询按
  // refetchOnMount 语义自动重拉（fresh 缓存仍零请求复用），并自然清空视图级临时错误态。
  return <AdminControlConsoleView key={props.view} {...props} />;
}

function AdminControlConsoleView({
  view,
  api = defaultControlApi,
  onNavigate,
}: {
  readonly view: ControlView;
  readonly api?: AdminControlApiContract;
  readonly onNavigate?: ((path: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const [userQuery, setUserQuery] = useState("");
  const [operationError, setOperationError] = useAdminNotice();
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string>();
  const [busy, setBusy] = useState(false);

  const needsOverview =
    view === "overview" ||
    view === "analytics" ||
    view === "settings" ||
    view === "models" ||
    view === "memory";
  const needsModelProviders = view === "models" || view === "settings";
  const needsAudits = view === "overview" || view === "audits";
  const auditLimit = view === "overview" ? 50 : 100;
  const needsCatalogProviders = view === "models";
  const needsUsers = view === "users";
  const needsIdentity = view === "identity";

  const overviewQuery = useQuery({
    queryKey: controlQueryKeys.overview,
    queryFn: () => api.overview(),
    enabled: needsOverview,
  });
  const modelProvidersQuery = useQuery({
    queryKey: controlQueryKeys.modelProviders,
    queryFn: () => api.listModelProviders(),
    enabled: needsModelProviders,
  });
  const auditsQuery = useQuery({
    queryKey: controlQueryKeys.audits(auditLimit),
    queryFn: () => api.listAudits(auditLimit),
    enabled: needsAudits,
  });
  const catalogProvidersQuery = useQuery({
    queryKey: controlQueryKeys.modelCatalogProviders,
    queryFn: () => api.listPiModelCatalogProviders(),
    enabled: needsCatalogProviders,
  });
  const usersQuery = useQuery({
    queryKey: controlQueryKeys.users(userQuery),
    queryFn: () =>
      api.listUsers({
        ...(userQuery.length === 0 ? {} : { query: userQuery }),
        limit: 100,
      }),
    enabled: needsUsers,
    // 搜索条件变更期间保留当前列表，避免退回空态占位文案。
    placeholderData: keepPreviousData,
  });
  const identityQuery = useQuery({
    queryKey: controlQueryKeys.identity,
    queryFn: () => api.getIdentityConfiguration(),
    enabled: needsIdentity,
  });

  const overview = overviewQuery.data;
  const items = modelProvidersQuery.data ?? emptyModelProviders;
  const auditTrail =
    auditsQuery.data === undefined ? (
      <p role="status" className="admin-card">
        {auditsQuery.isError ? t("somethingWentWrongPleaseTry10") : t("readingOperationRecords")}
      </p>
    ) : (
      <AuditTrail
        items={auditsQuery.data}
        {...(view === "overview" && onNavigate ? { onOpenAll: () => onNavigate("/audits") } : {})}
      />
    );
  const catalogProviders = catalogProvidersQuery.data ?? localPiModelCatalogProviders;
  const users = usersQuery.data;
  const identity = identityQuery.data;

  const activeQueryErrorEntry =
    needsOverview && overviewQuery.isError
      ? {
          key: `${view}:overview:${overviewQuery.errorUpdatedAt}:${overviewQuery.errorUpdateCount}`,
          error: overviewQuery.error,
        }
      : needsModelProviders && modelProvidersQuery.isError
        ? {
            key: `${view}:model-providers:${modelProvidersQuery.errorUpdatedAt}:${modelProvidersQuery.errorUpdateCount}`,
            error: modelProvidersQuery.error,
          }
        : needsAudits && auditsQuery.isError
          ? {
              key: `${view}:audits:${auditLimit}:${auditsQuery.errorUpdatedAt}:${auditsQuery.errorUpdateCount}`,
              error: auditsQuery.error,
            }
          : needsCatalogProviders && catalogProvidersQuery.isError
            ? {
                key: `${view}:catalog:${catalogProvidersQuery.errorUpdatedAt}:${catalogProvidersQuery.errorUpdateCount}`,
                error: catalogProvidersQuery.error,
              }
            : needsUsers && usersQuery.isError
              ? {
                  key: `${view}:users:${userQuery}:${usersQuery.errorUpdatedAt}:${usersQuery.errorUpdateCount}`,
                  error: usersQuery.error,
                }
              : needsIdentity && identityQuery.isError
                ? {
                    key: `${view}:identity:${identityQuery.errorUpdatedAt}:${identityQuery.errorUpdateCount}`,
                    error: identityQuery.error,
                  }
                : undefined;

  const visibleQueryError =
    activeQueryErrorEntry !== undefined && dismissedErrorKey !== activeQueryErrorEntry.key
      ? adminErrorMessage(activeQueryErrorEntry.error, t)
      : undefined;
  const error = operationError ?? visibleQueryError;

  const refresh = async (): Promise<{
    readonly overview?: AdminControlOverviewDto;
    readonly modelProviders?: readonly ModelProviderRevisionDto[];
  }> => {
    setOperationError(undefined);
    setDismissedErrorKey(undefined);
    const overviewPromise = needsOverview ? overviewQuery.refetch() : undefined;
    const modelProvidersPromise = needsModelProviders ? modelProvidersQuery.refetch() : undefined;
    const refetches: Promise<unknown>[] = [];
    if (overviewPromise !== undefined) refetches.push(overviewPromise);
    if (modelProvidersPromise !== undefined) refetches.push(modelProvidersPromise);
    if (needsAudits) refetches.push(auditsQuery.refetch());
    if (needsCatalogProviders) refetches.push(catalogProvidersQuery.refetch());
    if (needsUsers) refetches.push(usersQuery.refetch());
    if (needsIdentity) refetches.push(identityQuery.refetch());
    await Promise.all(refetches);
    const nextOverview = overviewPromise === undefined ? undefined : (await overviewPromise).data;
    const nextModelProviders =
      modelProvidersPromise === undefined ? undefined : (await modelProvidersPromise).data;
    return {
      ...(nextOverview === undefined ? {} : { overview: nextOverview }),
      ...(nextModelProviders === undefined ? {} : { modelProviders: nextModelProviders }),
    };
  };

  const invalidateModelQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: controlQueryKeys.overview }),
      queryClient.invalidateQueries({ queryKey: controlQueryKeys.modelProviders }),
      queryClient.invalidateQueries({ queryKey: controlQueryKeys.audits() }),
    ]);
  };

  const performOperation = async (
    work: () => Promise<unknown>,
    invalidateQueryKeys: readonly (readonly unknown[])[],
    invalidateOnErrorQueryKeys: readonly (readonly unknown[])[] = [],
  ): Promise<boolean> => {
    setBusy(true);
    try {
      await work();
      setOperationError(undefined);
      setDismissedErrorKey(undefined);
      // 仅失效受影响查询：当前激活视图刷新一次，未激活视图仅标脏待切换时按需重拉。
      await Promise.all(
        invalidateQueryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      return true;
    } catch (reason) {
      // 失败时保留输入与原并发检查值；用户显式刷新后才能基于新配置继续编辑。
      setOperationError(apiErrorNotice(reason));
      if (invalidateOnErrorQueryKeys.length > 0) {
        await Promise.all(
          invalidateOnErrorQueryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        );
      }
      return false;
    } finally {
      setBusy(false);
    }
  };
  const operation = async (
    work: () => Promise<unknown>,
    invalidateQueryKeys: readonly (readonly unknown[])[],
  ): Promise<void> => {
    await performOperation(work, invalidateQueryKeys);
  };

  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  return (
    <PageActionTarget.Provider value={headerActions}>
      <main
        className={
          view === "models"
            ? "admin-shell control-shell is-models-view"
            : "platform-workspace admin-page"
        }
      >
        {view !== "models" && (
          <header className="admin-page-head control-topbar">
            <div>
              <h1>{controlHeadings(t)[view][0]}</h1>
              <p className="admin-head-meta">{controlHeadings(t)[view][1]}</p>
            </div>
            <div className="admin-head-actions">
              <button
                type="button"
                className="quiet-button refresh-button"
                onClick={() => void refresh()}
              >
                {t("refresh")}
              </button>
              <div ref={setHeaderActions} />
            </div>
          </header>
        )}
        {view !== "models" && error !== undefined && (
          <div className="error-banner" role="alert">
            <span>
              <strong>{t("operationNotCompleted")}</strong>
              {error}
            </span>
            <button
              type="button"
              className="quiet-button"
              onClick={() => {
                setOperationError(undefined);
                if (activeQueryErrorEntry !== undefined) {
                  setDismissedErrorKey(activeQueryErrorEntry.key);
                }
              }}
            >
              {t("close")}
            </button>
          </div>
        )}
        {view === "overview" ? (
          overview === undefined ? (
            overviewQuery.isError ? (
              <ControlDataUnavailable
                title={t("operationalDataNotAvailableFor")}
                description={t("somethingWentWrongPleaseTry11")}
                onRetry={() => void refresh()}
              />
            ) : (
              <p className="empty-state large">{t("readingOverview")}</p>
            )
          ) : (
            <>
              <Overview value={overview} onNavigate={onNavigate} />
              {auditTrail}
            </>
          )
        ) : view === "analytics" ? (
          overview === undefined ? (
            overviewQuery.isError ? (
              <ControlDataUnavailable
                title={t("realStatisticsAreNotYet")}
                description={t("pleaseCheckTheServiceConnection")}
              />
            ) : (
              <p className="empty-state large">{t("loadingOperationData")}</p>
            )
          ) : (
            <>
              <OperationsDashboard value={overview} />
              <AgentMetricsDashboard api={api} />
            </>
          )
        ) : view === "users" ? (
          <UserManagementWorkspace
            value={users}
            loading={usersQuery.isPending}
            query={userQuery}
            busy={busy}
            onSearch={setUserQuery}
            onStatusChange={(userId, status) =>
              performOperation(
                () => api.updateUserStatus(userId, { status }),
                [controlQueryKeys.users(), controlQueryKeys.overview, controlQueryKeys.audits()],
              )
            }
          />
        ) : view === "identity" ? (
          <IdentityConfigurationPanel
            {...(identity === undefined ? {} : { value: identity })}
            busy={busy}
            onSave={(input) =>
              operation(
                () => api.updateIdentityConfiguration(input),
                [controlQueryKeys.identity, controlQueryKeys.audits()],
              )
            }
          />
        ) : view === "audits" ? (
          <div className="audit-workspace">{auditTrail}</div>
        ) : view === "settings" ? (
          <RuntimeSettingsWorkspace
            overview={overview}
            models={items}
            busy={busy}
            onSave={(form) =>
              operation(
                () =>
                  api.saveRuntimeSettingsConfiguration({
                    toolCallingMode: form.get("toolCallingMode") === "ptc" ? "ptc" : "native",
                    compactionEnabled: form.has("compactionEnabled"),
                    ...(value(form, "titleGeneration") === "deployment"
                      ? {}
                      : {
                          titleGeneration:
                            value(form, "titleGeneration") === "disabled"
                              ? { enabled: false as const }
                              : (JSON.parse(value(form, "titleGeneration")) as NonNullable<
                                  RuntimeSettingsConfigurationDto["titleGeneration"]
                                >),
                        }),
                    enabledTools: form.getAll("enabledTools") as RuntimeToolName[],
                    workerMaxConcurrentRuns: number(form, "workerMaxConcurrentRuns"),
                    userMaxConcurrentRunsPerTenant: number(form, "userMaxConcurrentRunsPerTenant"),
                    compactionSoftLimitPercent: number(form, "compactionSoftLimitPercent"),
                    compactionTargetPercent: number(form, "compactionTargetPercent"),
                    compactionRecentUserTokens: number(form, "compactionRecentUserTokens"),
                    compactionMaxOutputTokens: number(form, "compactionMaxOutputTokens"),
                    compactionTimeoutMs: number(form, "compactionTimeoutMs"),
                    expectedGeneration: number(form, "expectedGeneration"),
                  }),
                [controlQueryKeys.overview, controlQueryKeys.audits()],
              )
            }
          />
        ) : view === "models" ? (
          <ModelConfigWorkspace
            api={api}
            catalogProviders={catalogProviders}
            {...(overview === undefined ? {} : { overview })}
            controlUnavailable={overview === undefined && overviewQuery.isError}
            revisions={items}
            revisionsLoaded={modelProvidersQuery.isSuccess || modelProvidersQuery.isError}
            {...(visibleQueryError === undefined ? {} : { queryError: visibleQueryError })}
            onDismissQueryError={() => {
              if (activeQueryErrorEntry !== undefined) {
                setDismissedErrorKey(activeQueryErrorEntry.key);
              }
            }}
            onRefresh={refresh}
            onSaveProvider={async (input, options) => {
              const saved = await api.saveModelConfiguration(input);
              let restoreDefaultError: string | undefined;
              if (options?.preserveActive !== undefined) {
                try {
                  await api.publish(
                    "model-providers",
                    options.preserveActive.configuration.providerKey,
                    options.preserveActive.revision,
                    { expectedVersionToken: options.preserveActive.versionToken },
                  );
                } catch (reason) {
                  restoreDefaultError = adminErrorMessage(reason, t);
                }
              }
              await invalidateModelQueries();
              return restoreDefaultError === undefined
                ? { revision: saved }
                : { revision: saved, restoreDefaultError };
            }}
            onProbeProvider={async (revision) => {
              try {
                const probed = (await api.probe(
                  "model-providers",
                  revision.configuration.providerKey,
                  revision.revision,
                  { expectedVersionToken: revision.versionToken },
                )) as ModelProviderRevisionDto;
                await invalidateModelQueries();
                return probed;
              } catch (reason) {
                // 探测失败也会在服务端写入 failed 状态并递增 versionToken，刷新列表与概览以免后续重试冲突。
                await invalidateModelQueries();
                throw reason;
              }
            }}
            onActivateProvider={async (revision) => {
              const published = (await api.publish(
                "model-providers",
                revision.configuration.providerKey,
                revision.revision,
                { expectedVersionToken: revision.versionToken },
              )) as ModelProviderRevisionDto;
              await invalidateModelQueries();
              return published;
            }}
          />
        ) : (
          <section className="control-panel">
            <MemoryProviderWorkspace
              busy={busy}
              deploymentSettings={overview?.deploymentSettings ?? []}
              activeMemory={overview?.activeMemory}
              available={overview !== undefined}
              onSave={(form) =>
                operation(
                  () =>
                    api.saveMemoryConfiguration({
                      expectedGeneration: overview?.generation ?? 0,
                      providerKey: overview?.activeMemory?.configuration.providerKey ?? "mem0",
                      displayName: value(form, "displayName"),
                      providerKind: "mem0",
                      baseUrl: value(form, "baseUrl"),
                      apiSecretRef:
                        value(form, "apiKey") ||
                        overview?.activeMemory?.configuration.apiSecretRef === "managed:memory-api"
                          ? "managed:memory-api"
                          : "deployment:memory-api",
                      scopeSecretRef:
                        value(form, "apiKey") ||
                        overview?.activeMemory?.configuration.apiSecretRef === "managed:memory-api"
                          ? "platform:memory-scope"
                          : "deployment:memory-scope",
                      ...(value(form, "apiKey")
                        ? { apiKey: value(form, "apiKey") }
                        : overview?.activeMemory?.configuration.apiSecretRef ===
                            "managed:memory-api"
                          ? { reuseCredentialFromRevision: overview.activeMemory.revision }
                          : {}),
                      requestTimeoutMs: number(form, "requestTimeoutMs"),
                      enabled: form.get("enabled") === "on",
                    }),
                  [controlQueryKeys.overview, controlQueryKeys.audits()],
                )
              }
            />
          </section>
        )}
      </main>
    </PageActionTarget.Provider>
  );
}
