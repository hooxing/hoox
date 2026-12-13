import { type AdminTranslate, zh } from "./i18n/copy.js";
import {
  WEB_MAX_RESULT_COUNT,
  WEB_TOOL_NAMES,
  type WebFetchProvider,
  type WebProvider,
  type WebToolsConfiguration,
} from "@hoox/protocol";
import type { WebToolsTestErrorCode } from "./control-api.js";
import { type FieldValidationResult, validateApiKeyInput } from "./model-config-helpers.js";

export type WebToolName = (typeof WEB_TOOL_NAMES)[number];

export const WEB_API_KEY_MAX_LENGTH = 4096;
export const WEB_RESULT_COUNT_CHIPS = [3, 5, 8, 10] as const;

export interface WebProviderMeta {
  readonly id: WebProvider;
  readonly displayName: string;
  readonly mark: string;
  readonly avatarClass: string;
  readonly supportsSearch: boolean;
  readonly supportsFetch: boolean;
  readonly summary: string;
  readonly keyPlaceholder: string;
}

export const WEB_PROVIDER_CATALOG = (t: AdminTranslate = zh): readonly WebProviderMeta[] =>
  [
    {
      id: "deepseek",
      displayName: "DeepSeek",
      mark: "D",
      avatarClass: "is-deepseek",
      supportsSearch: true,
      supportsFetch: true,
      summary: t("tavilyOrSearchFetchHint"),
      keyPlaceholder: t("pasteDeepseekKey"),
    },
    {
      id: "baidu",
      displayName: t("baiduQianfan"),
      mark: t("baiduInitial"),
      avatarClass: "is-baidu",
      supportsSearch: true,
      supportsFetch: false,
      summary: t("baiduSearchOnlyHint"),
      keyPlaceholder: t("pasteBaiduKey"),
    },
    {
      id: "tavily",
      displayName: "Tavily",
      mark: "T",
      avatarClass: "is-tavily",
      supportsSearch: true,
      supportsFetch: true,
      summary: t("searchExtractHint"),
      keyPlaceholder: t("pasteTavilyKey"),
    },
  ] as const;

export const WEB_FETCH_PROVIDERS: readonly WebFetchProvider[] = ["deepseek", "tavily"] as const;

export interface WebToolCatalogItem {
  readonly name: WebToolName;
  readonly label: string;
  readonly description: string;
}

const WEB_TOOL_META_BY_NAME = (
  t: AdminTranslate = zh,
): Readonly<Record<WebToolName, WebToolCatalogItem>> => ({
  web_search: {
    name: "web_search",
    label: t("stepSearchWeb"),
    description: t("searchToolDescription"),
  },
  web_fetch: {
    name: "web_fetch",
    label: t("stepReadWebPage"),
    description: t("fetchToolDescription"),
  },
});

export const WEB_TOOL_CATALOG = (t: AdminTranslate = zh): readonly WebToolCatalogItem[] =>
  WEB_TOOL_NAMES.map((name) => WEB_TOOL_META_BY_NAME(t)[name]);

export function isWebToolName(value: string): value is WebToolName {
  return (WEB_TOOL_NAMES as readonly string[]).includes(value);
}

/** 判断工具在当前平台网页工具配置下是否实际生效；未加载平台配置时按可用计数。 */
export function isWebToolPlatformEffective(
  toolName: string,
  config?: WebToolsConfiguration,
): boolean {
  if (!isWebToolName(toolName) || config === undefined) return true;
  if (!config.enabled) return false;
  if (toolName === "web_search") return config.searchProvider !== null;
  return true;
}

export interface BuiltinToolAvailabilityCounts {
  readonly effectiveLimit: number;
  readonly inactiveLimit: number;
  readonly effectiveSelected: number;
  readonly preselectedInactive: number;
}

/** 统计内置工具的平台实际可用数与预选未生效网页工具数，避免关闭平台网页工具后仍显示全部可用。 */
export function countBuiltinToolAvailability(
  builtinToolLimit: readonly string[],
  selectedBuiltinTools: readonly string[] | undefined,
  config?: WebToolsConfiguration,
): BuiltinToolAvailabilityCounts {
  let effectiveLimit = 0;
  let inactiveLimit = 0;
  for (const name of builtinToolLimit) {
    if (isWebToolPlatformEffective(name, config)) effectiveLimit += 1;
    else inactiveLimit += 1;
  }
  let effectiveSelected = 0;
  let preselectedInactive = 0;
  for (const name of selectedBuiltinTools ?? []) {
    if (isWebToolPlatformEffective(name, config)) effectiveSelected += 1;
    else preselectedInactive += 1;
  }
  return { effectiveLimit, inactiveLimit, effectiveSelected, preselectedInactive };
}

export function formatBuiltinToolsLegend(
  counts: BuiltinToolAvailabilityCounts,
  t: AdminTranslate = zh,
): string {
  const base = t("selectedAvailableOnPlatform", counts.effectiveSelected, counts.effectiveLimit);
  if (counts.preselectedInactive > 0) {
    return t("builtinToolsWithInactive", base, counts.preselectedInactive);
  }
  return t("builtinToolsLabel", base);
}

/** 区分下拉选项中的已持久化 Key 与未保存草稿状态，避免输入未保存 Key 时误标「已配 Key」。 */
export function formatWebProviderKeyOptionStatus(
  savedConfigured: boolean,
  input: string,
  clearing: boolean,
  t: AdminTranslate = zh,
): string {
  if (clearing) return t("keyToClear");
  if (input.trim() !== "") return savedConfigured ? t("keyToReplace") : t("keyToSave");
  return savedConfigured ? t("keyConfiguredShort") : t("keyMissingShort");
}

export function webProviderDisplayName(provider: WebProvider, t: AdminTranslate = zh): string {
  return WEB_PROVIDER_CATALOG(t).find((item) => item.id === provider)?.displayName ?? provider;
}

export function webFetchModeLabel(
  provider: WebFetchProvider | null,
  t: AdminTranslate = zh,
): string {
  return provider === null ? t("builtinFetch") : webProviderDisplayName(provider, t);
}

export function formatWebToolsActiveSummary(
  config: Pick<WebToolsConfiguration, "enabled" | "fetchProvider" | "searchProvider">,
  t: AdminTranslate = zh,
): string {
  if (!config.enabled) return t("statusOff");
  const fetchLabel = webFetchModeLabel(config.fetchProvider, t);
  if (config.searchProvider === null) {
    return t("fetchOnlyProvider", fetchLabel);
  }
  return t("searchAndFetchSummary", webProviderDisplayName(config.searchProvider, t), fetchLabel);
}

export function validateWebApiKeyInput(
  raw: string,
  required: boolean,
  t: AdminTranslate = zh,
): FieldValidationResult {
  const base = validateApiKeyInput(raw, required, t);
  if (!base.ok) return base;
  if (base.value.length > WEB_API_KEY_MAX_LENGTH) {
    return {
      ok: false,
      error: t("apiKeyTooLong", WEB_API_KEY_MAX_LENGTH),
    };
  }
  return base;
}

export function validateDefaultResultCount(
  raw: string,
  t: AdminTranslate = zh,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (trimmed === "" || !/^\d+$/u.test(trimmed)) {
    return { ok: false, error: t("enterIntegerRange", WEB_MAX_RESULT_COUNT) };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > WEB_MAX_RESULT_COUNT) {
    return { ok: false, error: t("defaultResultsRange", WEB_MAX_RESULT_COUNT) };
  }
  return { ok: true, value: parsed };
}

export function formatWebTestErrorBadge(
  code: WebToolsTestErrorCode,
  upstreamStatus?: number,
  t: AdminTranslate = zh,
): string {
  switch (code) {
    case "KEY_MISSING":
      return t("noKeyConfigured");
    case "UPSTREAM_HTTP":
      if (upstreamStatus === undefined) return t("upstreamError");
      return upstreamStatus >= 200 && upstreamStatus < 300
        ? t("httpBusinessError", upstreamStatus)
        : `HTTP ${upstreamStatus}`;
    case "UPSTREAM_NETWORK":
      return t("networkError");
    case "UPSTREAM_TIMEOUT":
      return t("requestTimeout");
    case "INVALID_RESPONSE":
      return t("badResponse");
  }
}
