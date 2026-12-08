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

export const WEB_PROVIDER_CATALOG: readonly WebProviderMeta[] = [
  {
    id: "deepseek",
    displayName: "DeepSeek",
    mark: "D",
    avatarClass: "is-deepseek",
    supportsSearch: true,
    supportsFetch: true,
    summary: "支持公网搜索（Search）与网页抓取（Fetch）",
    keyPlaceholder: "粘贴 DeepSeek API Key",
  },
  {
    id: "baidu",
    displayName: "百度千帆",
    mark: "百",
    avatarClass: "is-baidu",
    supportsSearch: true,
    supportsFetch: false,
    summary: "支持百度千帆 AI 网页搜索（仅支持搜索，不支持抓取）",
    keyPlaceholder: "粘贴百度千帆 API Key（如 bce-v3/...）",
  },
  {
    id: "tavily",
    displayName: "Tavily",
    mark: "T",
    avatarClass: "is-tavily",
    supportsSearch: true,
    supportsFetch: true,
    summary: "支持公网搜索（Search）与网页抓取（Extract）",
    keyPlaceholder: "粘贴 Tavily API Key（如 tvly-...）",
  },
] as const;

export const WEB_FETCH_PROVIDERS: readonly WebFetchProvider[] = ["deepseek", "tavily"] as const;

export interface WebToolCatalogItem {
  readonly name: WebToolName;
  readonly label: string;
  readonly description: string;
}

const WEB_TOOL_META_BY_NAME: Readonly<Record<WebToolName, WebToolCatalogItem>> = {
  web_search: {
    name: "web_search",
    label: "搜索网页",
    description: "搜索公网资料并返回带来源 URL 的标题与摘要。",
  },
  web_fetch: {
    name: "web_fetch",
    label: "读取网页",
    description: "提取公网网页的 Markdown 正文，不运行浏览器脚本。",
  },
};

export const WEB_TOOL_CATALOG: readonly WebToolCatalogItem[] = WEB_TOOL_NAMES.map(
  (name) => WEB_TOOL_META_BY_NAME[name],
);

export function isWebToolName(value: string): value is WebToolName {
  return (WEB_TOOL_NAMES as readonly string[]).includes(value);
}

export function webProviderDisplayName(provider: WebProvider): string {
  return WEB_PROVIDER_CATALOG.find((item) => item.id === provider)?.displayName ?? provider;
}

export function webFetchModeLabel(provider: WebFetchProvider | null): string {
  return provider === null ? "内置抓取" : webProviderDisplayName(provider);
}

export function formatWebToolsActiveSummary(config: WebToolsConfiguration): string {
  if (!config.enabled) return "已关闭";
  const fetchLabel = webFetchModeLabel(config.fetchProvider);
  if (config.searchProvider === null) {
    return `仅网页抓取（${fetchLabel}）`;
  }
  return `搜索：${webProviderDisplayName(config.searchProvider)} · 抓取：${fetchLabel}`;
}

export function validateWebApiKeyInput(raw: string, required: boolean): FieldValidationResult {
  const base = validateApiKeyInput(raw, required);
  if (!base.ok) return base;
  if (base.value.length > WEB_API_KEY_MAX_LENGTH) {
    return {
      ok: false,
      error: `API Key 长度不能超过 ${WEB_API_KEY_MAX_LENGTH} 个字符。`,
    };
  }
  return base;
}

export function validateDefaultResultCount(
  raw: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (trimmed === "" || !/^\d+$/u.test(trimmed)) {
    return { ok: false, error: `请输入 1 至 ${WEB_MAX_RESULT_COUNT} 之间的整数。` };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > WEB_MAX_RESULT_COUNT) {
    return { ok: false, error: `默认返回条数需在 1 至 ${WEB_MAX_RESULT_COUNT} 之间。` };
  }
  return { ok: true, value: parsed };
}

export function formatWebTestErrorBadge(
  code: WebToolsTestErrorCode,
  upstreamStatus?: number,
): string {
  switch (code) {
    case "KEY_MISSING":
      return "未配置密钥";
    case "UPSTREAM_HTTP":
      if (upstreamStatus === undefined) return "上游错误";
      return upstreamStatus >= 200 && upstreamStatus < 300
        ? `HTTP ${upstreamStatus} 业务错误`
        : `HTTP ${upstreamStatus}`;
    case "UPSTREAM_NETWORK":
      return "网络错误";
    case "UPSTREAM_TIMEOUT":
      return "请求超时";
    case "INVALID_RESPONSE":
      return "响应异常";
  }
}
