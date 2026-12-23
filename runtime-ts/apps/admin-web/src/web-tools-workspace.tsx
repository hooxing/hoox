import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import {
  type SaveWebToolsConfiguration,
  WEB_DEFAULT_RESULT_COUNT,
  WEB_MAX_RESULT_COUNT,
  WEB_PROVIDERS,
  type WebFetchProvider,
  type WebProvider,
  type WebToolsConfiguration,
} from "@hoox/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { adminErrorMessage, operationDetail } from "./admin-error-message.js";
import { AdminApiError, isWriteDiscarded } from "./api.js";
import {
  AdminControlApi,
  type WebToolsApiContract,
  type WebToolsTestErrorCode,
} from "./control-api.js";
import {
  formatWebProviderKeyOptionStatus,
  formatWebTestErrorBadge,
  formatWebToolsActiveSummary,
  validateDefaultResultCount,
  validateWebApiKeyInput,
  WEB_API_KEY_MAX_LENGTH,
  WEB_FETCH_PROVIDERS,
  WEB_PROVIDER_CATALOG,
  WEB_RESULT_COUNT_CHIPS,
  webProviderDisplayName,
} from "./web-tools-helpers.js";

const defaultWebToolsApi = new AdminControlApi();
export const WEB_TOOLS_QUERY_KEY = ["admin-control", "web-tools"] as const;

type WebToolOperation = "search" | "fetch";
const WEB_TOOL_OPERATIONS: readonly WebToolOperation[] = ["search", "fetch"] as const;

type ProviderOperationResults = Partial<Record<WebToolOperation, ProviderTestFeedback>>;
type ProviderOperationTesting = Partial<Record<WebToolOperation, boolean>>;

interface ProviderKeyDraft {
  readonly replacing: boolean;
  readonly clearing: boolean;
  readonly input: string;
  readonly showKey: boolean;
}

interface WebToolsDraft {
  readonly enabled: boolean;
  readonly searchProvider: WebProvider | null;
  readonly fetchProvider: WebFetchProvider | null;
  readonly defaultResultCount: string;
  readonly keys: Readonly<Record<WebProvider, ProviderKeyDraft>>;
}

interface ProviderTestFeedback {
  readonly operation: WebToolOperation;
  readonly ok: boolean;
  readonly code?: WebToolsTestErrorCode;
  readonly upstreamStatus?: number;
  readonly message: string;
  readonly usedUnsavedKey: boolean;
}

function createDraftFromConfig(config: WebToolsConfiguration): WebToolsDraft {
  const emptyKey = (): ProviderKeyDraft => ({
    replacing: false,
    clearing: false,
    input: "",
    showKey: false,
  });
  return {
    enabled: config.enabled,
    searchProvider: config.searchProvider,
    fetchProvider: config.fetchProvider,
    defaultResultCount: String(config.defaultResultCount),
    keys: {
      deepseek: emptyKey(),
      baidu: emptyKey(),
      tavily: emptyKey(),
    },
  };
}

function providerWillHaveKey(
  config: WebToolsConfiguration,
  draft: WebToolsDraft,
  provider: WebProvider,
): boolean {
  const keyDraft = draft.keys[provider];
  if (keyDraft.clearing) return false;
  if (keyDraft.input.trim() !== "") return true;
  return config.configuredProviders[provider];
}

function formatProviderRouteHint(
  role: WebToolOperation,
  provider: WebProvider,
  savedConfigured: boolean,
  keyDraft: ProviderKeyDraft,
  t: AdminTranslate = zh,
): string {
  const name = webProviderDisplayName(provider, t);
  if (keyDraft.clearing) {
    return t("keyMarkedClearedBlocked", name);
  }
  if (keyDraft.input.trim() !== "") {
    return savedConfigured ? t("keyWillBeReplaced", name) : t("keyEnteredWillEnable", name);
  }
  if (savedConfigured) {
    return role === "search" ? t("searchToolWith", name) : t("fetchToolWith", name);
  }
  return t("keyRequiredToEnable", name);
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

function LoaderIcon() {
  return (
    <svg
      className="mc-spinning"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function AlertCircleIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" />
      <line x1="12" y1="8" x2="12" y2="12.5" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

function GlobeSearchIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7.5" />
      <path d="M3.8 11h14.4" />
      <path d="M11 3.5a11 11 0 0 1 0 15" />
      <path d="M11 3.5a11 11 0 0 0 0 15" />
      <line x1="16.6" y1="16.6" x2="21" y2="21" />
    </svg>
  );
}

function FieldError({
  id,
  message,
}: {
  readonly id?: string | undefined;
  readonly message?: string | undefined;
}) {
  if (message === undefined || message === "") return null;
  return (
    <p id={id} className="mc-field-error" role="alert">
      <AlertCircleIcon />
      <span>{message}</span>
    </p>
  );
}

export function WebToolsWorkspace({
  api = defaultWebToolsApi,
}: {
  readonly api?: Partial<WebToolsApiContract>;
}) {
  const { t } = useAdminCopy();
  const queryClient = useQueryClient();
  const stageRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const testSeqRef = useRef<Record<WebProvider, Record<WebToolOperation, number>>>({
    deepseek: { search: 0, fetch: 0 },
    baidu: { search: 0, fetch: 0 },
    tavily: { search: 0, fetch: 0 },
  });

  const [draft, setDraft] = useState<WebToolsDraft>();
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [focusedField, setFocusedField] = useState<string>();
  const [pendingFocus, setPendingFocus] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saveBanner, setSaveBanner] = useState<{
    readonly title: string;
    readonly detail: string;
  }>();
  const [toast, setToast] = useState<string>();
  const [testingByProvider, setTestingByProvider] = useState<
    Partial<Record<WebProvider, ProviderOperationTesting>>
  >({});
  const [testResults, setTestResults] = useState<
    Partial<Record<WebProvider, ProviderOperationResults>>
  >({});

  const hasReadApi = typeof api.getWebToolsConfiguration === "function";

  const configQuery = useQuery({
    queryKey: WEB_TOOLS_QUERY_KEY,
    queryFn: () => {
      if (typeof api.getWebToolsConfiguration !== "function") {
        throw new AdminApiError(t("webToolsApiUnavailable"), 503, true);
      }
      return api.getWebToolsConfiguration();
    },
    enabled: hasReadApi,
    staleTime: 0,
    retry: false,
  });

  const serverConfig = configQuery.data;

  useEffect(() => {
    if (serverConfig !== undefined && draft === undefined) {
      setDraft(createDraftFromConfig(serverConfig));
    }
  }, [draft, serverConfig]);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  useEffect(() => {
    if (pendingFocus === undefined) return;
    const selector = `[data-wt-field="${pendingFocus}"]`;
    const target = stageRef.current?.querySelector<HTMLElement>(selector);
    if (target) {
      target.focus();
      target.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
    setPendingFocus(undefined);
  }, [pendingFocus]);

  const showToast = (message: string) => {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(undefined), 4_000);
  };

  const isDirty = useMemo(() => {
    if (serverConfig === undefined || draft === undefined) return false;
    if (draft.enabled !== serverConfig.enabled) return true;
    if (draft.searchProvider !== serverConfig.searchProvider) return true;
    if (draft.fetchProvider !== serverConfig.fetchProvider) return true;
    if (draft.defaultResultCount.trim() !== String(serverConfig.defaultResultCount)) return true;
    return WEB_PROVIDERS.some(
      (provider) => draft.keys[provider].clearing || draft.keys[provider].input.trim() !== "",
    );
  }, [draft, serverConfig]);

  const clearFieldError = (field: string) => {
    setErrors((current) => {
      if (current[field] === undefined) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setFocusedField((current) => (current === field ? undefined : current));
  };

  const updateKeyDraft = (
    provider: WebProvider,
    updater: (current: ProviderKeyDraft) => ProviderKeyDraft,
  ) => {
    setDraft((current) => {
      if (current === undefined) return current;
      return {
        ...current,
        keys: {
          ...current.keys,
          [provider]: updater(current.keys[provider]),
        },
      };
    });
  };

  const invalidateProviderTest = (provider: WebProvider) => {
    for (const op of WEB_TOOL_OPERATIONS) {
      testSeqRef.current[provider][op] += 1;
    }
    setTestingByProvider((current) => {
      if (current[provider] === undefined) return current;
      const next = { ...current };
      delete next[provider];
      return next;
    });
    setTestResults((current) => {
      if (current[provider] === undefined) return current;
      const next = { ...current };
      delete next[provider];
      return next;
    });
  };

  const invalidateAllProviderTests = (clearSavedResults: boolean) => {
    for (const provider of WEB_PROVIDERS) {
      for (const op of WEB_TOOL_OPERATIONS) {
        testSeqRef.current[provider][op] += 1;
      }
    }
    setTestingByProvider({});
    setTestResults((current) => {
      if (clearSavedResults) return {};
      const next: Partial<Record<WebProvider, ProviderOperationResults>> = {};
      for (const provider of WEB_PROVIDERS) {
        const providerResults = current[provider];
        if (providerResults === undefined) continue;
        const kept: ProviderOperationResults = {};
        for (const op of WEB_TOOL_OPERATIONS) {
          const item = providerResults[op];
          if (item !== undefined && !item.usedUnsavedKey) {
            kept[op] = item;
          }
        }
        if (Object.keys(kept).length > 0) {
          next[provider] = kept;
        }
      }
      return next;
    });
  };

  const clearUnselectedEnabledErrors = (
    nextSearch: WebProvider | null,
    nextFetch: WebFetchProvider | null,
  ) => {
    setErrors((current) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(current)) {
        const provider = k.startsWith("apiKey:") ? (k.slice(7) as WebProvider) : undefined;
        if (
          provider !== undefined &&
          v.startsWith(t("whenEnabled")) &&
          provider !== nextSearch &&
          provider !== nextFetch
        ) {
          changed = true;
          continue;
        }
        next[k] = v;
      }
      return changed ? next : current;
    });
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setSaveBanner(undefined);
    try {
      const result = await configQuery.refetch();
      if (result.data !== undefined) {
        invalidateAllProviderTests(true);
        setDraft(createDraftFromConfig(result.data));
        setErrors({});
        setFocusedField(undefined);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleReset = () => {
    if (serverConfig === undefined) return;
    invalidateAllProviderTests(false);
    setDraft(createDraftFromConfig(serverConfig));
    setErrors({});
    setFocusedField(undefined);
    setSaveBanner(undefined);
  };

  const handleTestConnection = async (provider: WebProvider, operation: WebToolOperation) => {
    if (serverConfig === undefined || draft === undefined) return;
    if (typeof api.testWebToolsProvider !== "function") return;
    const keyDraft = draft.keys[provider];
    const trimmedInput = keyDraft.input.trim();
    const fieldKey = `apiKey:${provider}`;

    if (!providerWillHaveKey(serverConfig, draft, provider)) {
      return;
    }

    let apiKeyToSend: string | undefined;
    if (trimmedInput !== "") {
      const check = validateWebApiKeyInput(trimmedInput, true, t);
      if (!check.ok) {
        setErrors((current) => ({ ...current, [fieldKey]: check.error }));
        setFocusedField(fieldKey);
        setPendingFocus(fieldKey);
        return;
      }
      clearFieldError(fieldKey);
      apiKeyToSend = check.value;
    }

    const seq = testSeqRef.current[provider][operation] + 1;
    testSeqRef.current[provider][operation] = seq;
    setTestingByProvider((current) => ({
      ...current,
      [provider]: { ...current[provider], [operation]: true },
    }));
    setTestResults((current) => {
      const existing = current[provider];
      if (existing?.[operation] === undefined) return current;
      const nextProviderResults: ProviderOperationResults = { ...existing };
      delete nextProviderResults[operation];
      const next = { ...current };
      if (Object.keys(nextProviderResults).length === 0) {
        delete next[provider];
      } else {
        next[provider] = nextProviderResults;
      }
      return next;
    });

    try {
      const payload =
        operation === "search"
          ? {
              operation: "search" as const,
              provider,
              ...(apiKeyToSend === undefined ? {} : { apiKey: apiKeyToSend }),
            }
          : {
              operation: "fetch" as const,
              provider: provider as WebFetchProvider,
              ...(apiKeyToSend === undefined ? {} : { apiKey: apiKeyToSend }),
            };
      const result = await api.testWebToolsProvider(payload);
      if (testSeqRef.current[provider][operation] !== seq) return;
      if (result.ok) {
        setTestResults((current) => ({
          ...current,
          [provider]: {
            ...current[provider],
            [operation]: {
              operation,
              ok: true,
              message:
                operation === "search" ? t("searchConnectionPassed") : t("fetchConnectionPassed"),
              usedUnsavedKey: apiKeyToSend !== undefined,
            },
          },
        }));
      } else {
        setTestResults((current) => ({
          ...current,
          [provider]: {
            ...current[provider],
            [operation]: {
              operation,
              ok: false,
              code: result.code,
              ...(result.upstreamStatus === undefined
                ? {}
                : { upstreamStatus: result.upstreamStatus }),
              message: result.message,
              usedUnsavedKey: apiKeyToSend !== undefined,
            },
          },
        }));
      }
    } catch (reason) {
      if (testSeqRef.current[provider][operation] !== seq) return;
      if (isWriteDiscarded(reason)) return;
      setTestResults((current) => ({
        ...current,
        [provider]: {
          ...current[provider],
          [operation]: {
            operation,
            ok: false,
            message: adminErrorMessage(reason, t),
            usedUnsavedKey: apiKeyToSend !== undefined,
          },
        },
      }));
    } finally {
      if (testSeqRef.current[provider][operation] === seq) {
        setTestingByProvider((current) => {
          const existing = current[provider];
          if (existing?.[operation] === undefined) return current;
          const nextProviderTesting: ProviderOperationTesting = { ...existing };
          delete nextProviderTesting[operation];
          const next = { ...current };
          if (Object.keys(nextProviderTesting).length === 0) {
            delete next[provider];
          } else {
            next[provider] = nextProviderTesting;
          }
          return next;
        });
      }
    }
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      saving ||
      serverConfig === undefined ||
      draft === undefined ||
      typeof api.saveWebToolsConfiguration !== "function"
    ) {
      return;
    }

    const nextErrors: Record<string, string> = {};
    let firstField: string | undefined;
    const mark = (field: string, message: string) => {
      if (nextErrors[field] === undefined) nextErrors[field] = message;
      if (firstField === undefined) firstField = field;
    };

    const countCheck = validateDefaultResultCount(draft.defaultResultCount, t);
    if (!countCheck.ok) {
      mark("defaultResultCount", countCheck.error);
    }

    const apiKeyUpdates: Partial<Record<WebProvider, string | null>> = {};
    for (const provider of WEB_PROVIDERS) {
      const keyDraft = draft.keys[provider];
      if (keyDraft.clearing) {
        apiKeyUpdates[provider] = null;
      } else if (keyDraft.input.trim() !== "") {
        const keyCheck = validateWebApiKeyInput(keyDraft.input, true, t);
        if (!keyCheck.ok) {
          mark(`apiKey:${provider}`, keyCheck.error);
        } else {
          apiKeyUpdates[provider] = keyCheck.value;
        }
      }
    }

    if (draft.enabled) {
      for (const provider of WEB_PROVIDERS) {
        const missingForSearch = draft.searchProvider === provider;
        const missingForFetch = draft.fetchProvider === provider;
        if (
          (!missingForSearch && !missingForFetch) ||
          providerWillHaveKey(serverConfig, draft, provider)
        ) {
          continue;
        }
        const name = webProviderDisplayName(provider, t);
        const roleLabel =
          missingForSearch && missingForFetch
            ? t("searchAndFetch")
            : missingForSearch
              ? t("webSearch")
              : t("webFetch");
        mark(
          `apiKey:${provider}`,
          draft.keys[provider].clearing
            ? t("keyCannotClearWhileEnabled", name, roleLabel)
            : t("keyRequiredWhileEnabled", name, roleLabel),
        );
      }
    }

    if (firstField !== undefined || !countCheck.ok) {
      setErrors(nextErrors);
      setFocusedField(firstField);
      setPendingFocus(firstField);
      return;
    }

    setErrors({});
    setFocusedField(undefined);
    setSaveBanner(undefined);
    setSaving(true);

    const payload: SaveWebToolsConfiguration = {
      enabled: draft.enabled,
      searchProvider: draft.searchProvider,
      fetchProvider: draft.fetchProvider,
      defaultResultCount: countCheck.value,
      ...(Object.keys(apiKeyUpdates).length > 0 ? { apiKeys: apiKeyUpdates } : {}),
    };

    try {
      const saved = await api.saveWebToolsConfiguration(payload);
      queryClient.setQueryData(WEB_TOOLS_QUERY_KEY, saved);
      setDraft(createDraftFromConfig(saved));
      // 若某个已保存的供应商刚才以未保存密钥测试过，更新其提示不再显示「尚未保存」。
      setTestResults((current) => {
        const next: Partial<Record<WebProvider, ProviderOperationResults>> = { ...current };
        for (const provider of WEB_PROVIDERS) {
          const providerResults = next[provider];
          if (providerResults === undefined) continue;
          if (apiKeyUpdates[provider] === null) {
            delete next[provider];
          } else if (apiKeyUpdates[provider] !== undefined) {
            const updated: ProviderOperationResults = {};
            for (const op of WEB_TOOL_OPERATIONS) {
              const item = providerResults[op];
              if (item === undefined) continue;
              updated[op] = item.usedUnsavedKey ? { ...item, usedUnsavedKey: false } : item;
            }
            next[provider] = updated;
          }
        }
        return next;
      });
      showToast(saved.enabled ? t("webToolsSaved") : t("webToolsSavedOff"));
    } catch (reason) {
      if (isWriteDiscarded(reason)) return;
      setSaveBanner({
        title: t("saveError"),
        detail: adminErrorMessage(reason, t),
      });
    } finally {
      setSaving(false);
    }
  };

  const isForbidden =
    configQuery.isError &&
    configQuery.error instanceof AdminApiError &&
    configQuery.error.status === 403;

  return (
    <main className="wt-page">
      <div className="admin-page agent-page-wide workspace-page wt-stage" ref={stageRef}>
        <WorkspacePageHead
          title={t("webTools")}
          description={t("webToolsSubtitle")}
          actions={
            <>
              {" "}
              <button
                type="button"
                className="admin-btn admin-btn-outline"
                disabled={refreshing || saving || !hasReadApi}
                onClick={() => void handleRefresh()}
              >
                {refreshing ? <LoaderIcon /> : <RefreshIcon />}
                <span>{t("refresh")}</span>
              </button>
              {isDirty && (
                <button
                  type="button"
                  className="admin-btn admin-btn-outline"
                  disabled={saving}
                  onClick={handleReset}
                >
                  {t("revertChanges")}
                </button>
              )}
              {draft && serverConfig && hasReadApi && (
                <button
                  type="submit"
                  form="web-tool-config"
                  className="admin-btn admin-btn-primary"
                  disabled={saving}
                >
                  {saving ? t("saving") : t("saveAndApply")}
                </button>
              )}
            </>
          }
        />

        {!hasReadApi || (configQuery.isError && serverConfig === undefined) ? (
          isForbidden ? (
            <section className="mc-inline-alert is-warning" role="alert">
              <div className="mc-inline-alert-lead">
                <AlertCircleIcon />
                <div>
                  <strong>{t("platformAdminRequired")}</strong>
                  <p>{t("webToolsAdminOnly")}</p>
                </div>
              </div>
            </section>
          ) : (
            <section className="mc-inline-alert is-warning" role="alert">
              <div className="mc-inline-alert-lead">
                <AlertCircleIcon />
                <div>
                  <strong>{t("webToolsLoadError")}</strong>
                  <p>
                    {hasReadApi
                      ? adminErrorMessage(configQuery.error, t)
                      : t("controlApiUnavailable")}
                  </p>
                </div>
              </div>
              {hasReadApi && (
                <button
                  type="button"
                  className="mc-btn mc-btn-xs"
                  onClick={() => void handleRefresh()}
                >
                  {t("retry")}
                </button>
              )}
            </section>
          )
        ) : serverConfig === undefined || draft === undefined ? (
          <section className="mc-default-model-bar is-empty" aria-label={t("webToolsLoadingAria")}>
            <LoaderIcon />
            <span>{t("loadingWebToolsConfig")}</span>
          </section>
        ) : (
          <form
            id="web-tool-config"
            noValidate
            onSubmit={(event) => void handleSave(event)}
            className="wt-form"
          >
            {saveBanner !== undefined && (
              <div className="mc-inline-alert is-error" role="alert">
                <div className="mc-inline-alert-lead">
                  <AlertCircleIcon />
                  <div>
                    <strong>{saveBanner.title}</strong>
                    <p>{saveBanner.detail}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="mc-btn mc-btn-xs"
                  onClick={() => setSaveBanner(undefined)}
                >
                  {t("close")}
                </button>
              </div>
            )}

            {/* 卡片 1：启用开关与路由策略 */}
            <article className="mc-provider-card is-expanded">
              <div className="mc-editor-body">
                <div className="wt-master-head">
                  <div className="wt-master-identity">
                    <span className="wt-hero-mark" aria-hidden="true">
                      <GlobeSearchIcon />
                    </span>
                    <div className="wt-master-copy">
                      <div className="mc-provider-title-row">
                        <h2>{t("platformWebTools")}</h2>
                        <span className="admin-pill admin-pill-muted">
                          {draft.enabled ? t("enabled") : t("statusOff")}
                        </span>
                        {isDirty && <span className="mc-tag mc-tag-warning">{t("unsaved")}</span>}
                      </div>
                      <p className="wt-master-desc">
                        {draft.enabled
                          ? t(
                              "currentRoute",
                              formatWebToolsActiveSummary(
                                {
                                  ...serverConfig,
                                  enabled: draft.enabled,
                                  searchProvider: draft.searchProvider,
                                  fetchProvider: draft.fetchProvider,
                                },
                                t,
                              ),
                            )
                          : t("webToolsOffNote")}
                      </p>
                    </div>
                  </div>
                  <label className="wt-switch-control">
                    <span className="wt-switch-text">
                      {draft.enabled ? t("statusOn") : t("statusOff")}
                    </span>
                    <span className="wt-switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={t("enableWebTools")}
                        aria-checked={draft.enabled}
                        checked={draft.enabled}
                        disabled={saving}
                        onChange={(event) => {
                          const enabled = event.target.checked;
                          setDraft((current) => (current ? { ...current, enabled } : current));
                          if (!enabled) {
                            setErrors((current) => {
                              const next: Record<string, string> = {};
                              for (const [k, v] of Object.entries(current)) {
                                if (!v.startsWith(t("whenEnabled"))) next[k] = v;
                              }
                              return next;
                            });
                          }
                        }}
                      />
                      <span className="wt-switch-track" aria-hidden="true" />
                    </span>
                  </label>
                </div>

                <hr className="mc-card-divider" />

                <div className="mc-form-grid-2">
                  <div className="mc-field">
                    <label className="mc-field-label" htmlFor="wt-search-provider">
                      <span>{t("searchProviderWebSearch")}</span>
                    </label>
                    <select
                      id="wt-search-provider"
                      aria-label={t("searchProvider")}
                      className="mc-select"
                      value={draft.searchProvider ?? ""}
                      disabled={saving}
                      onChange={(event) => {
                        const raw = event.target.value;
                        const next: WebProvider | null =
                          raw === "deepseek" || raw === "baidu" || raw === "tavily" ? raw : null;
                        setDraft((current) =>
                          current ? { ...current, searchProvider: next } : current,
                        );
                        clearUnselectedEnabledErrors(next, draft.fetchProvider);
                      }}
                    >
                      <option value="">{t("noSearchFetchOnly")}</option>
                      {WEB_PROVIDER_CATALOG(t).map((provider) => {
                        const keyDraft = draft.keys[provider.id];
                        const statusText = formatWebProviderKeyOptionStatus(
                          serverConfig.configuredProviders[provider.id],
                          keyDraft.input,
                          keyDraft.clearing,
                          t,
                        );
                        return (
                          <option key={provider.id} value={provider.id}>
                            {provider.displayName}
                            {t === zh ? `（${statusText}）` : ` (${statusText})`}
                          </option>
                        );
                      })}
                    </select>
                    <p
                      className={`mc-field-hint${
                        draft.enabled &&
                        draft.searchProvider !== null &&
                        !providerWillHaveKey(serverConfig, draft, draft.searchProvider)
                          ? " is-warning"
                          : ""
                      }`}
                    >
                      {draft.searchProvider === null
                        ? t("noSearchProviderNote")
                        : formatProviderRouteHint(
                            "search",
                            draft.searchProvider,
                            serverConfig.configuredProviders[draft.searchProvider],
                            draft.keys[draft.searchProvider],
                            t,
                          )}
                    </p>
                  </div>

                  <div className="mc-field">
                    <label className="mc-field-label" htmlFor="wt-fetch-provider">
                      <span>{t("fetchProviderWebFetch")}</span>
                    </label>
                    <select
                      id="wt-fetch-provider"
                      aria-label={t("fetchProvider")}
                      className="mc-select"
                      value={draft.fetchProvider ?? ""}
                      disabled={saving}
                      onChange={(event) => {
                        const raw = event.target.value;
                        const next: WebFetchProvider | null =
                          raw === "deepseek" || raw === "tavily" ? raw : null;
                        setDraft((current) =>
                          current ? { ...current, fetchProvider: next } : current,
                        );
                        clearUnselectedEnabledErrors(draft.searchProvider, next);
                      }}
                    >
                      <option value="">{t("builtinFetchFree")}</option>
                      {WEB_FETCH_PROVIDERS.map((providerId) => {
                        const keyDraft = draft.keys[providerId];
                        const statusText = formatWebProviderKeyOptionStatus(
                          serverConfig.configuredProviders[providerId],
                          keyDraft.input,
                          keyDraft.clearing,
                          t,
                        );
                        return (
                          <option key={providerId} value={providerId}>
                            {webProviderDisplayName(providerId, t)}
                            {t === zh ? `（${statusText}）` : ` (${statusText})`}
                          </option>
                        );
                      })}
                    </select>
                    <p
                      className={`mc-field-hint${
                        draft.enabled &&
                        draft.fetchProvider !== null &&
                        !providerWillHaveKey(serverConfig, draft, draft.fetchProvider)
                          ? " is-warning"
                          : ""
                      }`}
                    >
                      {draft.fetchProvider === null
                        ? t("builtinFetchHint")
                        : formatProviderRouteHint(
                            "fetch",
                            draft.fetchProvider,
                            serverConfig.configuredProviders[draft.fetchProvider],
                            draft.keys[draft.fetchProvider],
                            t,
                          )}
                    </p>
                  </div>
                </div>

                <div className="wt-count-field-row">
                  <div className="mc-field wt-count-field">
                    <label className="mc-field-label" htmlFor="wt-default-result-count">
                      <span>{t("defaultSearchResults")}</span>
                      <span className="mc-field-label-sub">
                        {t("resultsRange", WEB_MAX_RESULT_COUNT, WEB_DEFAULT_RESULT_COUNT)}
                      </span>
                    </label>
                    <div className="wt-count-input-group">
                      <input
                        id="wt-default-result-count"
                        type="number"
                        min={1}
                        max={WEB_MAX_RESULT_COUNT}
                        step={1}
                        inputMode="numeric"
                        data-wt-field="defaultResultCount"
                        className={`mc-input mc-input-sm mc-tnum wt-count-input${
                          errors.defaultResultCount ? " is-invalid" : ""
                        }${focusedField === "defaultResultCount" ? " is-focused-error" : ""}`}
                        aria-invalid={errors.defaultResultCount !== undefined}
                        aria-describedby={
                          errors.defaultResultCount ? "wt-defaultResultCount-err" : undefined
                        }
                        value={draft.defaultResultCount}
                        disabled={saving}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          setDraft((current) =>
                            current ? { ...current, defaultResultCount: nextValue } : current,
                          );
                          if (validateDefaultResultCount(nextValue, t).ok) {
                            clearFieldError("defaultResultCount");
                          }
                        }}
                      />
                      <div className="mc-chip-row">
                        {WEB_RESULT_COUNT_CHIPS.map((count) => {
                          const active = draft.defaultResultCount.trim() === String(count);
                          return (
                            <button
                              key={count}
                              type="button"
                              className={`mc-cap-chip${active ? " is-active" : ""}`}
                              disabled={saving}
                              onClick={() => {
                                setDraft((current) =>
                                  current
                                    ? { ...current, defaultResultCount: String(count) }
                                    : current,
                                );
                                clearFieldError("defaultResultCount");
                              }}
                            >
                              {t("resultsCount", count)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {errors.defaultResultCount ? (
                      <FieldError
                        id="wt-defaultResultCount-err"
                        message={errors.defaultResultCount}
                      />
                    ) : (
                      <p className="mc-field-hint">{t("defaultResultsNote")}</p>
                    )}
                  </div>
                </div>
              </div>
            </article>

            {/* 区块标题：供应商连接 */}
            <div className="wt-section-heading">
              <div>
                <h2 className="admin-section-title">{t("providerConnection")}</h2>
                <p>{t("keyEncryptedVerifyFirst")}</p>
              </div>
            </div>

            <div className="mc-provider-stack">
              {WEB_PROVIDER_CATALOG(t).map((provider) => {
                const savedConfigured = serverConfig.configuredProviders[provider.id];
                const keyDraft = draft.keys[provider.id];
                const fieldKey = `apiKey:${provider.id}`;
                const fieldErr = errors[fieldKey];
                const providerTesting = testingByProvider[provider.id];
                const testingSearch = providerTesting?.search === true;
                const testingFetch = providerTesting?.fetch === true;
                const providerResults = testResults[provider.id];
                const visibleTestResults = WEB_TOOL_OPERATIONS.flatMap((op) => {
                  const item = providerResults?.[op];
                  return item === undefined ? [] : [item];
                });
                const usedForSearch =
                  serverConfig.enabled && serverConfig.searchProvider === provider.id;
                const usedForFetch =
                  serverConfig.enabled && serverConfig.fetchProvider === provider.id;
                const activeRoleTag =
                  usedForSearch && usedForFetch
                    ? t("currentSearchAndFetch")
                    : usedForSearch
                      ? t("currentSearch")
                      : usedForFetch
                        ? t("currentFetch")
                        : undefined;
                const hasError =
                  fieldErr !== undefined || visibleTestResults.some((item) => !item.ok);
                const willBeConfigured = providerWillHaveKey(serverConfig, draft, provider.id);
                const disabledTestTitle = willBeConfigured
                  ? undefined
                  : keyDraft.clearing
                    ? t("clearKeyMarkedFirst")
                    : t("enterApiKeyFirst");
                const keyStateLabel = keyDraft.clearing
                  ? t("keyToBeCleared")
                  : keyDraft.input.trim() !== ""
                    ? savedConfigured
                      ? t("keyToBeReplaced")
                      : t("keyToBeSaved")
                    : savedConfigured
                      ? t("savedEncrypted")
                      : t("noKeyConfigured");

                return (
                  <article
                    key={provider.id}
                    className={`mc-provider-card${hasError ? " has-card-error" : ""}`}
                    aria-label={t("webToolsConfigOf", provider.displayName)}
                  >
                    <div className="wt-provider-card-body">
                      <div className="wt-provider-card-head">
                        <div className="wt-provider-card-title">
                          <span className={`mc-provider-avatar ${provider.avatarClass}`}>
                            {provider.mark}
                          </span>
                          <div className="mc-provider-identity">
                            <div className="mc-provider-title-row">
                              <strong>{provider.displayName}</strong>

                              {activeRoleTag !== undefined && (
                                <span className="admin-pill admin-pill-lime">{activeRoleTag}</span>
                              )}
                              <span className="mc-tag mc-tag-muted">
                                {provider.supportsFetch
                                  ? t("searchAndFetchLabel")
                                  : t("searchOnly")}
                              </span>
                            </div>
                            <span className="mc-provider-subline">{provider.summary}</span>
                          </div>
                        </div>

                        <span className="mc-key-summary wt-provider-status-pill">
                          <span
                            className={`mc-status-dot${
                              keyDraft.clearing ? " is-error" : willBeConfigured ? "" : " is-muted"
                            }`}
                          />
                          <span>{keyStateLabel}</span>
                        </span>
                      </div>

                      {/* 密钥输入或已加密保存行 */}
                      {savedConfigured && !keyDraft.replacing && !keyDraft.clearing ? (
                        <div className="mc-field">
                          <div className="mc-field-label">
                            <span>API Key</span>
                            <span className="mc-field-label-sub">
                              {t("storedEncryptedNotShown")}
                            </span>
                          </div>
                          <div className="mc-secret-masked-row">
                            <span className="mc-secret-masked-value">
                              <LockIcon />
                              <span>{t("storedEncryptedMasked")}</span>
                            </span>
                            <div className="wt-secret-row-actions">
                              <button
                                type="button"
                                className="mc-btn mc-btn-xs mc-btn-ghost"
                                disabled={saving}
                                onClick={() => {
                                  updateKeyDraft(provider.id, (current) => ({
                                    ...current,
                                    replacing: true,
                                    clearing: false,
                                    input: "",
                                  }));
                                  clearFieldError(fieldKey);
                                  setPendingFocus(fieldKey);
                                }}
                              >
                                {t("replace")}
                              </button>
                              <button
                                type="button"
                                className="mc-btn mc-btn-xs mc-btn-danger-ghost"
                                disabled={saving}
                                onClick={() => {
                                  invalidateProviderTest(provider.id);
                                  updateKeyDraft(provider.id, (current) => ({
                                    ...current,
                                    replacing: false,
                                    clearing: true,
                                    input: "",
                                  }));
                                  clearFieldError(fieldKey);
                                }}
                              >
                                {t("clearSearch")}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : savedConfigured && keyDraft.clearing ? (
                        <div className="mc-field">
                          <div className="mc-field-label">
                            <span>API Key</span>
                          </div>
                          <div className="wt-secret-clearing-row">
                            <span>{t("savedKeyWillBeCleared")}</span>
                            <div className="wt-secret-row-actions">
                              <button
                                type="button"
                                data-wt-field={fieldKey}
                                className="mc-btn mc-btn-xs"
                                disabled={saving}
                                onClick={() => {
                                  updateKeyDraft(provider.id, (current) => ({
                                    ...current,
                                    clearing: false,
                                  }));
                                  clearFieldError(fieldKey);
                                }}
                              >
                                {t("undoClear")}
                              </button>
                              <button
                                type="button"
                                className="mc-btn mc-btn-xs mc-btn-ghost"
                                disabled={saving}
                                onClick={() => {
                                  updateKeyDraft(provider.id, (current) => ({
                                    ...current,
                                    clearing: false,
                                    replacing: true,
                                    input: "",
                                  }));
                                  clearFieldError(fieldKey);
                                  setPendingFocus(fieldKey);
                                }}
                              >
                                {t("enterNewKey")}
                              </button>
                            </div>
                          </div>
                          <FieldError id={`wt-${provider.id}-key-err`} message={fieldErr} />
                        </div>
                      ) : (
                        <div className="mc-field">
                          <div className="mc-field-label">
                            <label htmlFor={`wt-key-${provider.id}`}>
                              {provider.displayName} API Key
                              {draft.enabled &&
                                (usedForSearch || usedForFetch) &&
                                !savedConfigured && <span className="mc-req">*</span>}
                            </label>
                            {savedConfigured && (
                              <button
                                type="button"
                                className="mc-text-link-btn"
                                disabled={saving}
                                onClick={() => {
                                  invalidateProviderTest(provider.id);
                                  updateKeyDraft(provider.id, (current) => ({
                                    ...current,
                                    replacing: false,
                                    input: "",
                                    showKey: false,
                                  }));
                                  clearFieldError(fieldKey);
                                }}
                              >
                                {t("keepExistingKey")}
                              </button>
                            )}
                          </div>
                          <div className="mc-secret-input-wrap">
                            <input
                              id={`wt-key-${provider.id}`}
                              type={keyDraft.showKey ? "text" : "password"}
                              autoComplete="new-password"
                              spellCheck={false}
                              maxLength={WEB_API_KEY_MAX_LENGTH}
                              data-wt-field={fieldKey}
                              className={`mc-input${fieldErr ? " is-invalid" : ""}${
                                focusedField === fieldKey ? " is-focused-error" : ""
                              }`}
                              aria-invalid={fieldErr !== undefined}
                              aria-describedby={fieldErr ? `wt-${provider.id}-key-err` : undefined}
                              placeholder={
                                savedConfigured
                                  ? t("enterNewApiKeyToReplace")
                                  : provider.keyPlaceholder
                              }
                              value={keyDraft.input}
                              disabled={saving}
                              onChange={(event) => {
                                const nextValue = event.target.value;
                                invalidateProviderTest(provider.id);
                                updateKeyDraft(provider.id, (current) => ({
                                  ...current,
                                  input: nextValue,
                                }));
                                if (
                                  fieldErr !== undefined &&
                                  (nextValue.trim() === ""
                                    ? !draft.enabled || (!usedForSearch && !usedForFetch)
                                    : validateWebApiKeyInput(nextValue, true, t).ok)
                                ) {
                                  clearFieldError(fieldKey);
                                }
                              }}
                              onBlur={() => {
                                const trimmed = keyDraft.input.trim();
                                if (trimmed !== keyDraft.input) {
                                  updateKeyDraft(provider.id, (current) => ({
                                    ...current,
                                    input: trimmed,
                                  }));
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="mc-secret-eye-btn"
                              aria-label={
                                keyDraft.showKey
                                  ? t("hideProviderApiKey", provider.displayName)
                                  : t("showProviderApiKey", provider.displayName)
                              }
                              title={keyDraft.showKey ? t("hide") : t("show")}
                              onClick={() =>
                                updateKeyDraft(provider.id, (current) => ({
                                  ...current,
                                  showKey: !current.showKey,
                                }))
                              }
                            >
                              {keyDraft.showKey ? <EyeOffIcon /> : <EyeIcon />}
                            </button>
                          </div>
                          {fieldErr ? (
                            <FieldError id={`wt-${provider.id}-key-err`} message={fieldErr} />
                          ) : (
                            <p className="mc-field-hint">{t("keyEncryptedNote")}</p>
                          )}
                        </div>
                      )}

                      {/* 测试连接工具条 */}
                      <div className="wt-provider-test-bar">
                        <div className="wt-provider-test-actions">
                          <button
                            type="button"
                            className="mc-btn mc-btn-sm"
                            title={disabledTestTitle}
                            disabled={!willBeConfigured || testingSearch || saving}
                            onClick={() => void handleTestConnection(provider.id, "search")}
                          >
                            {testingSearch && <LoaderIcon />}
                            <span>{testingSearch ? t("testingSearch") : t("testSearch")}</span>
                          </button>
                          {provider.supportsFetch && (
                            <button
                              type="button"
                              className="mc-btn mc-btn-sm"
                              title={disabledTestTitle}
                              disabled={!willBeConfigured || testingFetch || saving}
                              onClick={() => void handleTestConnection(provider.id, "fetch")}
                            >
                              {testingFetch && <LoaderIcon />}
                              <span>{testingFetch ? t("testingFetch") : t("testFetch")}</span>
                            </button>
                          )}
                        </div>
                        <span className="mc-field-hint">
                          {keyDraft.clearing
                            ? t("keyMarkedClearedNoTest")
                            : keyDraft.input.trim() !== ""
                              ? t("testsCurrentInputKey")
                              : savedConfigured
                                ? t("testWithSavedKey")
                                : t("enterKeyToTest")}
                        </span>
                      </div>

                      {visibleTestResults.length > 0 && (
                        <div className="wt-test-results">
                          {visibleTestResults.map((testResult) => (
                            <div
                              key={testResult.operation}
                              className={`wt-test-result ${testResult.ok ? "is-success" : "is-error"}`}
                              role={testResult.ok ? "status" : "alert"}
                            >
                              <div className="wt-test-result-lead">
                                {testResult.ok ? <CheckIcon /> : <AlertCircleIcon />}
                                <div className="wt-test-result-copy">
                                  <div className="wt-test-result-title">
                                    <strong>
                                      {testResult.ok
                                        ? operationDetail(testResult.message, testResult.code, t)
                                        : t(
                                            "providerConnectionNotPassed",
                                            testResult.operation === "search"
                                              ? t("searchAction")
                                              : t("fetchAction"),
                                          )}
                                    </strong>
                                    {!testResult.ok && testResult.code !== undefined && (
                                      <span className="mc-tag wt-test-error-tag">
                                        {formatWebTestErrorBadge(
                                          testResult.code,
                                          testResult.upstreamStatus,
                                          t,
                                        )}
                                      </span>
                                    )}
                                    {testResult.usedUnsavedKey && (
                                      <span className="mc-tag mc-tag-muted">{t("unsavedKey")}</span>
                                    )}
                                  </div>
                                  {testResult.ok ? (
                                    testResult.usedUnsavedKey && <p>{t("unsavedKeyNote")}</p>
                                  ) : (
                                    <p>{operationDetail(testResult.message, testResult.code, t)}</p>
                                  )}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </form>
        )}

        {toast !== undefined && (
          <div className="mc-toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}
      </div>
    </main>
  );
}
