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
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminApiError } from "./api.js";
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
): string {
  const name = webProviderDisplayName(provider);
  if (keyDraft.clearing) {
    return `已标记清除 ${name} 密钥，启用状态下不可清除当前所选供应商密钥。`;
  }
  if (keyDraft.input.trim() !== "") {
    return savedConfigured
      ? `将替换为新输入的 ${name} 密钥，点击下方「保存并生效」后生效。`
      : `已填入 ${name} 密钥，点击下方「保存并生效」后启用。`;
  }
  if (savedConfigured) {
    return role === "search"
      ? `使用 ${name} 搜索公网资料并返回来源摘要。`
      : `使用 ${name} 提取公网网页正文为 Markdown。`;
  }
  return `需在下方填入 ${name} 的 API Key 才可启用。`;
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
        throw new AdminApiError("网页工具配置接口不可用。", 503, true);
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
          v.startsWith("启用状态下") &&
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
      const check = validateWebApiKeyInput(trimmedInput, true);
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
              message: operation === "search" ? "搜索连接测试通过" : "抓取连接测试通过",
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
      setTestResults((current) => ({
        ...current,
        [provider]: {
          ...current[provider],
          [operation]: {
            operation,
            ok: false,
            message: adminErrorMessage(reason),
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

    const countCheck = validateDefaultResultCount(draft.defaultResultCount);
    if (!countCheck.ok) {
      mark("defaultResultCount", countCheck.error);
    }

    const apiKeyUpdates: Partial<Record<WebProvider, string | null>> = {};
    for (const provider of WEB_PROVIDERS) {
      const keyDraft = draft.keys[provider];
      if (keyDraft.clearing) {
        apiKeyUpdates[provider] = null;
      } else if (keyDraft.input.trim() !== "") {
        const keyCheck = validateWebApiKeyInput(keyDraft.input, true);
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
        const name = webProviderDisplayName(provider);
        const roleLabel =
          missingForSearch && missingForFetch
            ? "网页搜索与网页抓取"
            : missingForSearch
              ? "网页搜索"
              : "网页抓取";
        mark(
          `apiKey:${provider}`,
          draft.keys[provider].clearing
            ? `启用状态下已选「${name}」用于${roleLabel}，不可清除其密钥。`
            : `启用状态下已选「${name}」用于${roleLabel}，请先填写 API Key。`,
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
      showToast(
        saved.enabled ? "网页工具配置已保存并生效。" : "网页工具配置已保存（当前已关闭）。",
      );
    } catch (reason) {
      setSaveBanner({
        title: "保存失败",
        detail: adminErrorMessage(reason),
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
    <main className="admin-shell control-shell is-models-view">
      <div className="models-stage wt-stage" ref={stageRef}>
        <header className="mc-page-head">
          <div>
            <h1>网页工具</h1>
            <p>
              为 Agent 提供平台内置的公网搜索（<code>web_search</code>）与网页抓取（
              <code>web_fetch</code>），无需启动沙箱，保存即生效。
            </p>
          </div>
          <button
            type="button"
            className="mc-btn mc-btn-sm"
            disabled={refreshing || saving || !hasReadApi}
            onClick={() => void handleRefresh()}
          >
            {refreshing ? <LoaderIcon /> : <RefreshIcon />}
            <span>刷新</span>
          </button>
        </header>

        {!hasReadApi || (configQuery.isError && serverConfig === undefined) ? (
          isForbidden ? (
            <section className="mc-inline-alert is-warning" role="alert">
              <div className="mc-inline-alert-lead">
                <AlertCircleIcon />
                <div>
                  <strong>需要平台管理员权限</strong>
                  <p>网页工具配置及供应商密钥仅平台管理员可查看或修改。</p>
                </div>
              </div>
            </section>
          ) : (
            <section className="mc-inline-alert is-warning" role="alert">
              <div className="mc-inline-alert-lead">
                <AlertCircleIcon />
                <div>
                  <strong>无法读取网页工具配置</strong>
                  <p>
                    {hasReadApi ? adminErrorMessage(configQuery.error) : "控制面接口暂不可用。"}
                  </p>
                </div>
              </div>
              {hasReadApi && (
                <button
                  type="button"
                  className="mc-btn mc-btn-xs"
                  onClick={() => void handleRefresh()}
                >
                  重试
                </button>
              )}
            </section>
          )
        ) : serverConfig === undefined || draft === undefined ? (
          <section className="mc-default-model-bar is-empty" aria-label="网页工具加载状态">
            <LoaderIcon />
            <span>正在读取网页工具配置…</span>
          </section>
        ) : (
          <form noValidate onSubmit={(event) => void handleSave(event)} className="wt-form">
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
                  关闭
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
                        <h2>平台网页工具</h2>
                        <span
                          className={`mc-tag ${draft.enabled ? "mc-tag-success" : "mc-tag-muted"}`}
                        >
                          {draft.enabled ? "已启用" : "已关闭"}
                        </span>
                        {isDirty && <span className="mc-tag mc-tag-warning">未保存</span>}
                      </div>
                      <p className="wt-master-desc">
                        {draft.enabled
                          ? `当前路由：${formatWebToolsActiveSummary({
                              ...serverConfig,
                              enabled: draft.enabled,
                              searchProvider: draft.searchProvider,
                              fetchProvider: draft.fetchProvider,
                            })}`
                          : "关闭期间，所有 Agent 均不会装配网页搜索或网页抓取工具。"}
                      </p>
                    </div>
                  </div>
                  <label className="wt-switch-control">
                    <span className="wt-switch-text">{draft.enabled ? "已开启" : "已关闭"}</span>
                    <span className="wt-switch">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label="启用网页工具"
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
                                if (!v.startsWith("启用状态下")) next[k] = v;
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
                      <span>搜索供应商（web_search）</span>
                    </label>
                    <select
                      id="wt-search-provider"
                      aria-label="搜索供应商"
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
                      <option value="">不启用搜索（仅提供网页抓取）</option>
                      {WEB_PROVIDER_CATALOG.map((provider) => {
                        const keyDraft = draft.keys[provider.id];
                        const statusText = formatWebProviderKeyOptionStatus(
                          serverConfig.configuredProviders[provider.id],
                          keyDraft.input,
                          keyDraft.clearing,
                        );
                        return (
                          <option key={provider.id} value={provider.id}>
                            {provider.displayName}（{statusText}）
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
                        ? "未选搜索供应商时，仅向 Agent 提供网页抓取（web_fetch）。"
                        : formatProviderRouteHint(
                            "search",
                            draft.searchProvider,
                            serverConfig.configuredProviders[draft.searchProvider],
                            draft.keys[draft.searchProvider],
                          )}
                    </p>
                  </div>

                  <div className="mc-field">
                    <label className="mc-field-label" htmlFor="wt-fetch-provider">
                      <span>抓取供应商（web_fetch）</span>
                    </label>
                    <select
                      id="wt-fetch-provider"
                      aria-label="抓取供应商"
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
                      <option value="">内置抓取（免费，无需 API Key）</option>
                      {WEB_FETCH_PROVIDERS.map((providerId) => {
                        const keyDraft = draft.keys[providerId];
                        const statusText = formatWebProviderKeyOptionStatus(
                          serverConfig.configuredProviders[providerId],
                          keyDraft.input,
                          keyDraft.clearing,
                        );
                        return (
                          <option key={providerId} value={providerId}>
                            {webProviderDisplayName(providerId)}（{statusText}）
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
                        ? "内置 HTTP + Readability + Markdown 抓取静态公网页面，无需 API Key；百度仅支持搜索。"
                        : formatProviderRouteHint(
                            "fetch",
                            draft.fetchProvider,
                            serverConfig.configuredProviders[draft.fetchProvider],
                            draft.keys[draft.fetchProvider],
                          )}
                    </p>
                  </div>
                </div>

                <div className="wt-count-field-row">
                  <div className="mc-field wt-count-field">
                    <label className="mc-field-label" htmlFor="wt-default-result-count">
                      <span>默认搜索结果数</span>
                      <span className="mc-field-label-sub">
                        1–{WEB_MAX_RESULT_COUNT} 条，缺省 {WEB_DEFAULT_RESULT_COUNT}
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
                          if (validateDefaultResultCount(nextValue).ok) {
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
                              {count} 条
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
                      <p className="mc-field-hint">模型调用 web_search 未指定条数时采用此值。</p>
                    )}
                  </div>
                </div>
              </div>
            </article>

            {/* 区块标题：供应商密钥与连接测试 */}
            <div className="wt-section-heading">
              <div>
                <h2>供应商密钥与连接测试</h2>
                <p>
                  各家 API Key
                  经服务端加密保存，保存后不再回显明文；测试连接可直接验证输入框中的新密钥，不会自动保存。
                </p>
              </div>
            </div>

            <div className="mc-provider-stack">
              {WEB_PROVIDER_CATALOG.map((provider) => {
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
                const usedForSearch = draft.searchProvider === provider.id;
                const usedForFetch = draft.fetchProvider === provider.id;
                const activeRoleTag =
                  usedForSearch && usedForFetch
                    ? "当前搜索与抓取"
                    : usedForSearch
                      ? "当前搜索"
                      : usedForFetch
                        ? "当前抓取"
                        : undefined;
                const hasError =
                  fieldErr !== undefined || visibleTestResults.some((item) => !item.ok);
                const willBeConfigured = providerWillHaveKey(serverConfig, draft, provider.id);
                const disabledTestTitle = willBeConfigured
                  ? undefined
                  : keyDraft.clearing
                    ? "已标记清除密钥，请先撤销清除或输入新密钥"
                    : "请先输入 API Key";
                const keyStateLabel = keyDraft.clearing
                  ? "待清除密钥"
                  : keyDraft.input.trim() !== ""
                    ? savedConfigured
                      ? "待替换密钥"
                      : "待保存密钥"
                    : savedConfigured
                      ? "已加密保存"
                      : "未配置密钥";

                return (
                  <article
                    key={provider.id}
                    className={`mc-provider-card${hasError ? " has-card-error" : ""}`}
                    aria-label={`${provider.displayName} 网页工具配置`}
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
                              <span className="mc-provider-key-label">{provider.id}</span>
                              {activeRoleTag !== undefined && (
                                <span className="mc-tag mc-tag-brand">{activeRoleTag}</span>
                              )}
                              <span className="mc-tag mc-tag-muted">
                                {provider.supportsFetch ? "搜索 · 抓取" : "仅搜索"}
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
                            <span className="mc-field-label-sub">已加密保存，不回显明文</span>
                          </div>
                          <div className="mc-secret-masked-row">
                            <span className="mc-secret-masked-value">
                              <LockIcon />
                              <span>已加密保存（••••••••）</span>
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
                                更换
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
                                清除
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
                            <span>将在点击「保存并生效」后清除已保存密钥</span>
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
                                撤销清除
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
                                输入新密钥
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
                                保留原密钥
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
                                  ? "输入新 API Key 以替换，留空则保留原密钥"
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
                                    : validateWebApiKeyInput(nextValue, true).ok)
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
                                  ? `隐藏 ${provider.displayName} API Key`
                                  : `显示 ${provider.displayName} API Key`
                              }
                              title={keyDraft.showKey ? "隐藏" : "显示"}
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
                            <p className="mc-field-hint">
                              密钥经服务端加密存入数据库，保存后不回显明文。
                            </p>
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
                            <span>{testingSearch ? "正在测试搜索…" : "测试搜索"}</span>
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
                              <span>{testingFetch ? "正在测试抓取…" : "测试抓取"}</span>
                            </button>
                          )}
                        </div>
                        <span className="mc-field-hint">
                          {keyDraft.clearing
                            ? "已标记清除密钥，撤销清除或输入新密钥后可测试"
                            : keyDraft.input.trim() !== ""
                              ? "将使用当前输入框密钥测试，不会自动保存"
                              : savedConfigured
                                ? "使用已保存密钥测试连接"
                                : "输入密钥后即可先测试再保存"}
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
                                        ? testResult.message
                                        : `${testResult.operation === "search" ? "搜索" : "抓取"}连接测试失败`}
                                    </strong>
                                    {!testResult.ok && testResult.code !== undefined && (
                                      <span className="mc-tag wt-test-error-tag">
                                        {formatWebTestErrorBadge(
                                          testResult.code,
                                          testResult.upstreamStatus,
                                        )}
                                      </span>
                                    )}
                                    {testResult.usedUnsavedKey && (
                                      <span className="mc-tag mc-tag-muted">未保存密钥</span>
                                    )}
                                  </div>
                                  {testResult.ok ? (
                                    testResult.usedUnsavedKey && (
                                      <p>
                                        验证的是当前输入框中的密钥，请点击下方「保存并生效」持久化。
                                      </p>
                                    )
                                  ) : (
                                    <p>{testResult.message}</p>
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

            {/* 底部保存操作栏 */}
            <section className="mc-provider-card wt-save-card" aria-label="保存网页工具配置">
              <div className="mc-editor-foot wt-save-foot">
                <div className="mc-editor-foot-left">
                  <span>
                    {isDirty
                      ? "有未保存更改，点击右侧按钮保存并立即对后续调用生效。"
                      : "保存即生效，新会话按当前开关与供应商配置装配工具。"}
                  </span>
                </div>
                <div className="mc-editor-foot-right">
                  {isDirty && (
                    <button
                      type="button"
                      className="mc-btn mc-btn-sm"
                      disabled={saving}
                      onClick={handleReset}
                    >
                      还原更改
                    </button>
                  )}
                  <button
                    type="submit"
                    className="mc-btn mc-btn-sm mc-btn-primary"
                    disabled={saving}
                  >
                    {saving ? "正在保存…" : "保存并生效"}
                  </button>
                </div>
              </div>
            </section>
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
