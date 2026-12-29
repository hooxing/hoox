import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import {
  type AdminControlOverviewDto,
  type ModelProviderModelConfigurationDto,
  type ModelProviderProtocol,
  type ModelProviderRevisionDto,
  type PiModelCatalogModelDto,
  type PiModelCatalogProviderDto,
  type SaveModelProviderConfigurationRequest,
  sameModelProviderBaseUrl,
} from "@hoox/protocol";
import { Select } from "antd";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminApiError, isWriteDiscarded } from "./api.js";
import type { AdminControlApiContract } from "./control-api.js";
import {
  buildCustomProviderKey,
  CONTEXT_WINDOW_CHIPS,
  DEFAULT_MANUAL_CONTEXT_WINDOW,
  DEFAULT_MANUAL_MAX_TOKENS,
  formatExactTokenHint,
  formatPriceCompact,
  formatTemplateBaseUrlHint,
  formatTokenCompact,
  formatTokenEditable,
  hasTemplatePlaceholder,
  hostnameOf,
  isModelProviderProtocol,
  isSecretLikeProviderKey,
  LARGE_CATALOG_THRESHOLD,
  latestModelRevisions,
  MAX_PROVIDER_MODELS,
  MAX_TOKENS_CHIPS,
  MODEL_PROTOCOL_OPTIONS,
  modelProtocolOption,
  parseTokenShorthand,
  pickInitialLargeCatalogIds,
  resolveModelRowSummary,
  resolveSavedDefaultModelId,
  sortCatalogProviders,
  stripDefaultModelPrefix,
  validateApiKeyInput,
  validateBaseUrlInput,
  validatePriceInput,
} from "./model-config-helpers.js";
import { modelDiscoveryCopy } from "./model-discovery-copy.js";
import { ModelProviderIcon } from "./model-provider-icon.js";
import { findLocalPiModelCatalogModels } from "./pi-model-catalog.js";

type DraftScope = "edit" | "add-catalog" | "add-custom";
const PICKER_PAGE_SIZE = 60;

interface EditableModelRow {
  readonly uid: string;
  readonly id: string;
  readonly name: string;
  readonly protocol: ModelProviderProtocol | undefined;
  readonly enabled: boolean;
  readonly reasoning: boolean;
  readonly supportsImages: boolean;
  readonly contextWindow: string;
  readonly maxTokens: string;
  readonly currency: string;
  readonly inputPrice: string;
  readonly outputPrice: string;
  readonly cacheReadPrice: string;
  readonly pricingFromCatalog: boolean;
}

interface CardBanner {
  readonly kind: "warning" | "error";
  readonly title: string;
  readonly detail: string;
  readonly showReload?: boolean;
}

interface DiscoverErrorState {
  readonly title: string;
  readonly detail: string;
}

interface ProviderDraft {
  readonly isNew: boolean;
  readonly providerKey: string;
  readonly catalogId: string | undefined;
  readonly protocol: ModelProviderProtocol;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly templateBaseUrlHint: string | undefined;
  readonly templateBaseUrlPlaceholder: string | undefined;
  readonly isCustom: boolean;
  readonly credentialConfigured: boolean;
  readonly sourceRevision: number | undefined;
  readonly sourceBaseUrl?: string;
  readonly sourceDefaultModelId: string | undefined;
  readonly expectedGeneration: number;
  readonly replacingKey: boolean;
  readonly apiKeyInput: string;
  readonly showKey: boolean;
  readonly modelsOpen: boolean;
  readonly advancedOpen: boolean;
  readonly expandedRows: Readonly<Record<string, boolean>>;
  readonly pricingOpen: Readonly<Record<string, boolean>>;
  readonly models: readonly EditableModelRow[];
  readonly setAsDefault: boolean;
  readonly discoverError: DiscoverErrorState | undefined;
  readonly banner: CardBanner | undefined;
  readonly errors: Readonly<Record<string, string>>;
  readonly focusedField: string | undefined;
}

interface PickerItem {
  readonly id: string;
  readonly name: string;
  readonly protocol: ModelProviderProtocol | undefined;
  readonly reasoning: boolean;
  readonly supportsImages: boolean;
  readonly contextWindow: number | undefined;
  readonly maxTokens: number | undefined;
  readonly pricing: PiModelCatalogModelDto["pricing"] | undefined;
  readonly checked: boolean;
}

type ActiveModal =
  | {
      readonly kind: "discover";
      readonly scope: DraftScope;
      readonly search: string;
      readonly items: readonly PickerItem[];
    }
  | {
      readonly kind: "catalog-pick";
      readonly scope: DraftScope;
      readonly providerId: string;
      readonly displayName: string;
      readonly totalCount: number;
      readonly search: string;
      readonly items: readonly PickerItem[];
    };

function nextUid(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function rowFromSavedModel(
  model: ModelProviderModelConfigurationDto,
  providerProtocol: ModelProviderProtocol,
): EditableModelRow {
  return {
    uid: nextUid("saved"),
    id: model.id,
    name: model.name,
    protocol:
      model.protocol !== undefined && model.protocol !== providerProtocol
        ? model.protocol
        : undefined,
    enabled: model.enabled,
    reasoning: model.reasoning,
    supportsImages: model.input.includes("image"),
    contextWindow: formatTokenEditable(model.contextWindow),
    maxTokens: formatTokenEditable(model.maxTokens),
    currency: model.pricing?.currency ?? "USD",
    inputPrice:
      model.pricing?.inputPerMillion === undefined ? "" : String(model.pricing.inputPerMillion),
    outputPrice:
      model.pricing?.outputPerMillion === undefined ? "" : String(model.pricing.outputPerMillion),
    cacheReadPrice:
      model.pricing?.cacheReadPerMillion === undefined
        ? ""
        : String(model.pricing.cacheReadPerMillion),
    pricingFromCatalog: false,
  };
}

function connectionModelSignature(rows: readonly EditableModelRow[]): string {
  return JSON.stringify(
    rows.map((row) => [
      row.id.trim(),
      row.protocol,
      row.enabled,
      row.reasoning,
      row.supportsImages,
      row.contextWindow,
      row.maxTokens,
    ]),
  );
}

// 连接测试只读已保存的版本；这些字段改过后，测试结果说明不了表单里当前填写的内容。
function hasUnsavedConnectionChanges(
  draft: ProviderDraft,
  saved: ModelProviderRevisionDto,
): boolean {
  const config = saved.configuration;
  return (
    draft.apiKeyInput.trim() !== "" ||
    draft.protocol !== config.protocol ||
    !sameModelProviderBaseUrl(config.baseUrl, draft.baseUrl) ||
    connectionModelSignature(draft.models) !==
      connectionModelSignature(
        config.models.map((model) => rowFromSavedModel(model, config.protocol)),
      )
  );
}

function rowFromCatalogModel(
  model: PiModelCatalogModelDto,
  providerProtocol: ModelProviderProtocol,
): EditableModelRow {
  return {
    uid: nextUid("cat"),
    id: model.id,
    name: model.name,
    protocol: model.api !== providerProtocol ? model.api : undefined,
    enabled: true,
    reasoning: model.reasoning,
    supportsImages: model.input.includes("image"),
    contextWindow: formatTokenEditable(model.contextWindow),
    maxTokens: formatTokenEditable(model.maxTokens),
    currency: model.pricing?.currency ?? "USD",
    inputPrice:
      model.pricing?.inputPerMillion === undefined ? "" : String(model.pricing.inputPerMillion),
    outputPrice:
      model.pricing?.outputPerMillion === undefined ? "" : String(model.pricing.outputPerMillion),
    cacheReadPrice:
      model.pricing?.cacheReadPerMillion === undefined
        ? ""
        : String(model.pricing.cacheReadPerMillion),
    pricingFromCatalog: model.pricing !== undefined,
  };
}

function blankManualModelRow(): EditableModelRow {
  return {
    uid: nextUid("manual"),
    id: "",
    name: "",
    protocol: undefined,
    enabled: true,
    reasoning: false,
    supportsImages: false,
    contextWindow: "",
    maxTokens: "",
    currency: "USD",
    inputPrice: "",
    outputPrice: "",
    cacheReadPrice: "",
    pricingFromCatalog: false,
  };
}

function createCatalogDraft(
  provider: PiModelCatalogProviderDto,
  models: readonly PiModelCatalogModelDto[],
  expectedGeneration: number,
  setAsDefault: boolean,
  t: AdminTranslate = zh,
): ProviderDraft {
  const isTemplateUrl = hasTemplatePlaceholder(provider.baseUrl);
  const templateExample = provider.baseUrl.replace(/\{([A-Z0-9_]+)\}/gu, "<$1>");
  return {
    isNew: true,
    providerKey: provider.providerId,
    catalogId: provider.providerId,
    protocol: provider.protocol,
    displayName: provider.displayName,
    baseUrl: isTemplateUrl ? "" : provider.baseUrl,
    templateBaseUrlHint: isTemplateUrl ? formatTemplateBaseUrlHint(provider.baseUrl, t) : undefined,
    templateBaseUrlPlaceholder: isTemplateUrl ? templateExample : undefined,
    isCustom: false,
    credentialConfigured: false,
    sourceRevision: undefined,
    sourceDefaultModelId: undefined,
    expectedGeneration,
    replacingKey: true,
    apiKeyInput: "",
    showKey: false,
    modelsOpen: true,
    advancedOpen: isTemplateUrl,
    expandedRows: {},
    pricingOpen: {},
    models: models
      .slice(0, MAX_PROVIDER_MODELS)
      .map((model) => rowFromCatalogModel(model, provider.protocol)),
    setAsDefault,
    discoverError: undefined,
    banner: undefined,
    errors: {},
    focusedField: undefined,
  };
}

function createBlankCustomDraft(expectedGeneration: number): ProviderDraft {
  return {
    isNew: true,
    providerKey: "",
    catalogId: undefined,
    protocol: "openai-completions",
    displayName: "",
    baseUrl: "",
    templateBaseUrlHint: undefined,
    templateBaseUrlPlaceholder: undefined,
    isCustom: true,
    credentialConfigured: false,
    sourceRevision: undefined,
    sourceDefaultModelId: undefined,
    expectedGeneration,
    replacingKey: true,
    apiKeyInput: "",
    showKey: false,
    modelsOpen: true,
    advancedOpen: false,
    expandedRows: {},
    pricingOpen: {},
    models: [],
    setAsDefault: false,
    discoverError: undefined,
    banner: undefined,
    errors: {},
    focusedField: undefined,
  };
}

function createSavedDraft(
  revision: ModelProviderRevisionDto,
  catalogProvider: PiModelCatalogProviderDto | undefined,
  expectedGeneration: number,
  t: AdminTranslate = zh,
): ProviderDraft {
  const config = revision.configuration;
  const isCustom = catalogProvider === undefined;
  const isTemplateUrl =
    catalogProvider !== undefined && hasTemplatePlaceholder(catalogProvider.baseUrl);
  return {
    isNew: false,
    providerKey: config.providerKey,
    catalogId: catalogProvider?.providerId,
    protocol: config.protocol,
    displayName: config.displayName,
    baseUrl: config.baseUrl,
    templateBaseUrlHint:
      isTemplateUrl && catalogProvider !== undefined
        ? formatTemplateBaseUrlHint(catalogProvider.baseUrl, t)
        : undefined,
    templateBaseUrlPlaceholder:
      isTemplateUrl && catalogProvider !== undefined
        ? catalogProvider.baseUrl.replace(/\{([A-Z0-9_]+)\}/gu, "<$1>")
        : undefined,
    isCustom,
    credentialConfigured: config.credentialConfigured,
    sourceRevision: revision.revision,
    sourceBaseUrl: config.baseUrl,
    sourceDefaultModelId: config.defaultModelId,
    expectedGeneration,
    replacingKey: !config.credentialConfigured,
    apiKeyInput: "",
    showKey: false,
    modelsOpen: true,
    advancedOpen: false,
    expandedRows: {},
    pricingOpen: {},
    models: config.models.map((model) => rowFromSavedModel(model, config.protocol)),
    setAsDefault: false,
    discoverError: undefined,
    banner: undefined,
    errors: {},
    focusedField: undefined,
  };
}

function hasRowError(errors: Readonly<Record<string, string>>, uid: string): boolean {
  const prefix = `model:${uid}:`;
  return Object.keys(errors).some((key) => key.startsWith(prefix));
}

function hasModelSectionError(errors: Readonly<Record<string, string>>): boolean {
  return Object.keys(errors).some((key) => key === "models" || key.startsWith("model:"));
}

function hasAdvancedError(draft: ProviderDraft): boolean {
  if (draft.isCustom) return false;
  return Boolean(draft.errors.displayName || draft.errors.baseUrl);
}

function validateProviderDraft(
  draft: ProviderDraft,
  t: AdminTranslate = zh,
): {
  readonly valid: boolean;
  readonly nextDraft: ProviderDraft;
} {
  const errors: Record<string, string> = {};
  const expandedRows: Record<string, boolean> = { ...draft.expandedRows };
  const pricingOpen: Record<string, boolean> = { ...draft.pricingOpen };
  let modelsOpen = draft.modelsOpen;
  let advancedOpen = draft.advancedOpen;
  let firstField: string | undefined;

  const mark = (field: string, message: string) => {
    if (errors[field] === undefined) errors[field] = message;
    if (firstField === undefined) firstField = field;
  };

  if (draft.isCustom) {
    if (draft.displayName.trim() === "") {
      mark("displayName", t("displayNameRequiredExample"));
    } else if (Array.from(draft.displayName.trim()).length > 120) {
      mark("displayName", t("displayNameTooLong"));
    }
    const urlCheck = validateBaseUrlInput(draft.baseUrl, t);
    if (!urlCheck.ok) mark("baseUrl", urlCheck.error);
  }

  const addressChanged =
    draft.sourceBaseUrl !== undefined &&
    !sameModelProviderBaseUrl(draft.sourceBaseUrl, draft.baseUrl);
  const keyRequired = draft.isNew || !draft.credentialConfigured || addressChanged;
  if (keyRequired || draft.replacingKey) {
    const keyCheck = validateApiKeyInput(draft.apiKeyInput, keyRequired, t);
    if (!keyCheck.ok) {
      mark(
        "apiKey",
        addressChanged && draft.apiKeyInput.trim() === ""
          ? modelDiscoveryCopy(t).addressChanged
          : keyCheck.error,
      );
    }
  }

  if (draft.models.length === 0) {
    modelsOpen = true;
    mark("models", draft.isCustom ? t("addAtLeastOneModelHint") : t("addAtLeastOneModel"));
  } else if (draft.models.length > MAX_PROVIDER_MODELS) {
    modelsOpen = true;
    mark("models", t("modelLimitPerProvider", MAX_PROVIDER_MODELS));
  } else {
    const seenIds = new Set<string>();
    let enabledCount = 0;
    for (const model of draft.models) {
      if (model.enabled) enabledCount += 1;
      const trimmedId = model.id.trim();
      if (trimmedId === "") {
        mark(`model:${model.uid}:id`, t("modelIdRequired"));
        expandedRows[model.uid] = true;
        modelsOpen = true;
      } else if (trimmedId.length > 255) {
        mark(`model:${model.uid}:id`, t("modelIdTooLong"));
        expandedRows[model.uid] = true;
        modelsOpen = true;
      } else if (seenIds.has(trimmedId)) {
        mark(`model:${model.uid}:id`, t("modelIdDuplicate", trimmedId));
        expandedRows[model.uid] = true;
        modelsOpen = true;
      } else {
        seenIds.add(trimmedId);
      }

      if (model.name.trim().length > 120) {
        mark(`model:${model.uid}:name`, t("displayNameTooLong"));
        expandedRows[model.uid] = true;
        modelsOpen = true;
      }

      const ctxCheck = parseTokenShorthand(model.contextWindow, DEFAULT_MANUAL_CONTEXT_WINDOW, t);
      if (!ctxCheck.ok) {
        mark(`model:${model.uid}:contextWindow`, ctxCheck.error);
        expandedRows[model.uid] = true;
        modelsOpen = true;
      }
      const maxCheck = parseTokenShorthand(model.maxTokens, DEFAULT_MANUAL_MAX_TOKENS, t);
      if (!maxCheck.ok) {
        mark(`model:${model.uid}:maxTokens`, maxCheck.error);
        expandedRows[model.uid] = true;
        modelsOpen = true;
      } else if (ctxCheck.ok && maxCheck.value > ctxCheck.value) {
        mark(`model:${model.uid}:maxTokens`, t("maxOutputExceedsContext"));
        expandedRows[model.uid] = true;
        modelsOpen = true;
      }

      const hasAnyPrice = [model.inputPrice, model.outputPrice, model.cacheReadPrice].some(
        (item) => item.trim() !== "",
      );
      if (hasAnyPrice) {
        if (!/^[A-Z]{3}$/u.test(model.currency.trim().toUpperCase())) {
          mark(`model:${model.uid}:currency`, t("currencyCodeRequired"));
          expandedRows[model.uid] = true;
          pricingOpen[model.uid] = true;
          modelsOpen = true;
        }
        const inputErr = validatePriceInput(model.inputPrice, t("inputPrice"), t);
        if (inputErr !== undefined) {
          mark(`model:${model.uid}:inputPrice`, inputErr);
          expandedRows[model.uid] = true;
          pricingOpen[model.uid] = true;
          modelsOpen = true;
        }
        const outputErr = validatePriceInput(model.outputPrice, t("outputPrice"), t);
        if (outputErr !== undefined) {
          mark(`model:${model.uid}:outputPrice`, outputErr);
          expandedRows[model.uid] = true;
          pricingOpen[model.uid] = true;
          modelsOpen = true;
        }
        const cacheErr = validatePriceInput(model.cacheReadPrice, t("cacheReadPrice"), t);
        if (cacheErr !== undefined) {
          mark(`model:${model.uid}:cacheReadPrice`, cacheErr);
          expandedRows[model.uid] = true;
          pricingOpen[model.uid] = true;
          modelsOpen = true;
        }
      }
    }
    if (enabledCount === 0) {
      modelsOpen = true;
      mark("models", t("keepOneEnabledModel"));
    }
  }

  if (!draft.isCustom) {
    if (draft.displayName.trim() === "") {
      mark("displayName", t("displayNameEmpty"));
      advancedOpen = true;
    } else if (Array.from(draft.displayName.trim()).length > 120) {
      mark("displayName", t("displayNameTooLong"));
      advancedOpen = true;
    }
    const urlCheck = validateBaseUrlInput(draft.baseUrl, t);
    if (!urlCheck.ok) {
      mark("baseUrl", urlCheck.error);
      advancedOpen = true;
    }
  }

  return {
    valid: firstField === undefined,
    nextDraft: {
      ...draft,
      replacingKey: draft.replacingKey || errors.apiKey !== undefined,
      modelsOpen,
      advancedOpen,
      expandedRows,
      pricingOpen,
      errors,
      focusedField: firstField,
      banner: firstField === undefined ? undefined : draft.banner,
    },
  };
}

function buildModelsPayload(
  rows: readonly EditableModelRow[],
  providerProtocol: ModelProviderProtocol,
  t: AdminTranslate = zh,
): ModelProviderModelConfigurationDto[] {
  return rows.map((row) => {
    const ctx = parseTokenShorthand(row.contextWindow, DEFAULT_MANUAL_CONTEXT_WINDOW, t);
    const max = parseTokenShorthand(row.maxTokens, DEFAULT_MANUAL_MAX_TOKENS, t);
    const trimmedId = row.id.trim();
    const trimmedName = row.name.trim() || trimmedId;
    const inputPrice = row.inputPrice.trim();
    const outputPrice = row.outputPrice.trim();
    const cacheReadPrice = row.cacheReadPrice.trim();
    const hasPricing = inputPrice !== "" || outputPrice !== "" || cacheReadPrice !== "";
    const modelProtocol =
      row.protocol !== undefined && row.protocol !== providerProtocol ? row.protocol : undefined;
    return {
      id: trimmedId,
      name: trimmedName,
      ...(modelProtocol === undefined ? {} : { protocol: modelProtocol }),
      enabled: row.enabled,
      reasoning: row.reasoning,
      input: row.supportsImages ? ["text", "image"] : ["text"],
      contextWindow: ctx.ok ? ctx.value : DEFAULT_MANUAL_CONTEXT_WINDOW,
      maxTokens: max.ok ? max.value : DEFAULT_MANUAL_MAX_TOKENS,
      ...(hasPricing
        ? {
            pricing: {
              currency: row.currency.trim().toUpperCase(),
              ...(inputPrice === "" ? {} : { inputPerMillion: Number(inputPrice) }),
              ...(outputPrice === "" ? {} : { outputPerMillion: Number(outputPrice) }),
              ...(cacheReadPrice === "" ? {} : { cacheReadPerMillion: Number(cacheReadPrice) }),
            },
          }
        : {}),
    };
  });
}

function formatDiscoverFailure(message: string, t: AdminTranslate = zh): DiscoverErrorState {
  const detail = stripDefaultModelPrefix(message, "list") ?? message;
  return {
    title: modelDiscoveryCopy(t).failed(detail),
    detail: modelDiscoveryCopy(t).manualFallback,
  };
}

function mapSaveErrorToDraft(
  draft: ProviderDraft,
  reason: unknown,
  t: AdminTranslate = zh,
): ProviderDraft {
  const message = adminErrorMessage(reason, t);
  if (reason instanceof AdminApiError && reason.status === 409) {
    if (message.includes(t("compressionMaxOutput"))) {
      return {
        ...draft,
        banner: {
          kind: "error",
          title: t("cannotSaveCompressionConflict"),
          detail: message,
        },
      };
    }
    if (message.includes(t("reuse")) || message.includes(t("reenterApiKey"))) {
      return {
        ...draft,
        replacingKey: true,
        errors: { ...draft.errors, apiKey: message },
        focusedField: "apiKey",
      };
    }
    return {
      ...draft,
      banner: {
        kind: "warning",
        title: t("configConflict"),
        detail: draft.isNew
          ? t("configConflictBody")
          : t("configConflictBodyNamed", draft.displayName.trim() || draft.providerKey),
        showReload: true,
      },
    };
  }
  if (reason instanceof AdminApiError && reason.status === 400) {
    if (
      message.includes(t("placeholder")) ||
      message.includes(t("providerUrl")) ||
      message.includes(t("baseUrl"))
    ) {
      return {
        ...draft,
        advancedOpen: draft.isCustom ? draft.advancedOpen : true,
        errors: { ...draft.errors, baseUrl: message },
        focusedField: "baseUrl",
      };
    }
    if (message.includes(t("apiKey")) || message.includes("API Key")) {
      return {
        ...draft,
        replacingKey: true,
        errors: { ...draft.errors, apiKey: message },
        focusedField: "apiKey",
      };
    }
    if (message.includes(t("displayName"))) {
      return {
        ...draft,
        advancedOpen: draft.isCustom ? draft.advancedOpen : true,
        errors: { ...draft.errors, displayName: message },
        focusedField: "displayName",
      };
    }
  }
  return {
    ...draft,
    banner: {
      kind: "error",
      title: t("saveError"),
      detail: message,
    },
  };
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

function InfoIcon() {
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
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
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

function CloseIcon() {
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
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function PlusIcon() {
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
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a1.5 1.5 0 0 1-1.5 1.4h-9A1.5 1.5 0 0 1 6 20L5 6" />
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
      <path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z" />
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
      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.2 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94" />
      <path d="M9.9 4.24A10.6 10.6 0 0 1 12 5c6.2 0 10 7 10 7a21.8 21.8 0 0 1-3.17 4.31" />
      <path d="M14.12 14.12a3 3 0 0 1-4.24-4.24" />
      <line x1="2" y1="2" x2="22" y2="22" />
    </svg>
  );
}

function SearchIcon() {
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
      <line x1="20" y1="20" x2="16.4" y2="16.4" />
    </svg>
  );
}

function DownloadIcon() {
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
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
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
      <path d="M21 12a9 9 0 1 1-6.22-8.56" />
    </svg>
  );
}

function FieldError({
  id,
  message,
}: {
  readonly id?: string;
  readonly message: string | undefined;
}) {
  if (message === undefined) return null;
  return (
    <p id={id} className="mc-field-error" role="alert">
      <AlertCircleIcon />
      <span>{message}</span>
    </p>
  );
}

export interface SaveModelProviderOptions {
  readonly preserveActive?: ModelProviderRevisionDto;
}

export interface SaveModelProviderResult {
  readonly revision: ModelProviderRevisionDto;
  readonly restoreDefaultError?: string;
}

export interface ModelConfigWorkspaceProps {
  readonly credentialTarget?: string;
  readonly translate?: AdminTranslate;
  readonly api: Pick<
    AdminControlApiContract,
    "findPiModelCatalogModels" | "discoverModelProviderModels"
  >;
  readonly revisions: readonly ModelProviderRevisionDto[];
  readonly revisionsLoaded: boolean;
  readonly catalogProviders: readonly PiModelCatalogProviderDto[];
  readonly overview?: AdminControlOverviewDto;
  readonly controlUnavailable: boolean;
  readonly queryError?: string;
  readonly onDismissQueryError: () => void;
  readonly onRefresh: () => Promise<{
    readonly overview?: AdminControlOverviewDto;
    readonly modelProviders?: readonly ModelProviderRevisionDto[];
  }>;
  readonly onSaveProvider: (
    input: SaveModelProviderConfigurationRequest,
    options?: SaveModelProviderOptions,
  ) => Promise<SaveModelProviderResult | ModelProviderRevisionDto>;
  readonly onProbeProvider: (
    revision: ModelProviderRevisionDto,
  ) => Promise<ModelProviderRevisionDto>;
  readonly onActivateProvider: (
    revision: ModelProviderRevisionDto,
  ) => Promise<ModelProviderRevisionDto>;
}

export function ModelConfigWorkspace({
  credentialTarget,
  translate,
  api,
  revisions,
  revisionsLoaded,
  catalogProviders,
  overview,
  controlUnavailable,
  queryError,
  onDismissQueryError,
  onRefresh,
  onSaveProvider,
  onProbeProvider,
  onActivateProvider,
}: ModelConfigWorkspaceProps) {
  const { locale, t: adminTranslate } = useAdminCopy();
  const t = translate ?? adminTranslate;
  const stageRef = useRef<HTMLDivElement>(null);
  const catalogCacheRef = useRef(new Map<string, readonly PiModelCatalogModelDto[]>());
  const firstRunPopulatedForRef = useRef<string | undefined>(undefined);
  const overviewGenerationRef = useRef(overview?.generation ?? 0);
  overviewGenerationRef.current = overview?.generation ?? 0;
  const toastTimerRef = useRef<number | undefined>(undefined);

  const sortedCatalogProviders = useMemo(
    () => sortCatalogProviders(catalogProviders),
    [catalogProviders],
  );
  const catalogById = useMemo(
    () => new Map(catalogProviders.map((provider) => [provider.providerId, provider])),
    [catalogProviders],
  );
  const providers = useMemo(() => latestModelRevisions(revisions), [revisions]);
  const existingProviderKeys = useMemo(
    () => new Set(providers.map((item) => item.configuration.providerKey)),
    [providers],
  );

  const [editingKey, setEditingKey] = useState<string>();
  const [editDraft, setEditDraft] = useState<ProviderDraft>();
  const [firstRunDraft, setFirstRunDraft] = useState<ProviderDraft>();
  const [firstRunDismissed, setFirstRunDismissed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addTab, setAddTab] = useState<"catalog" | "custom">("catalog");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogDraft, setCatalogDraft] = useState<ProviderDraft>();
  const [customDraft, setCustomDraft] = useState<ProviderDraft>(() =>
    createBlankCustomDraft(overview?.generation ?? 0),
  );
  const [catalogModelsByProvider, setCatalogModelsByProvider] = useState<
    Readonly<Record<string, readonly PiModelCatalogModelDto[]>>
  >({});
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [savingScope, setSavingScope] = useState<DraftScope>();
  const [switchingDefault, setSwitchingDefault] = useState(false);
  const [testingKeys, setTestingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [localProbeSuccesses, setLocalProbeSuccesses] = useState<
    Readonly<Record<string, { readonly revision: number; readonly detail: string }>>
  >({});
  const [localProbeFailures, setLocalProbeFailures] = useState<
    Readonly<Record<string, { readonly revision: number; readonly detail: string }>>
  >({});
  const [topBanner, setTopBanner] = useState<{ readonly title: string; readonly detail: string }>();
  const [modal, setModal] = useState<ActiveModal>();
  const [pickerVisibleCount, setPickerVisibleCount] = useState(PICKER_PAGE_SIZE);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const pickerListRef = useRef<HTMLDivElement>(null);
  const modalKind = modal?.kind;
  const modalScope = modal?.scope;
  useEffect(() => {
    if (modalKind === "discover" && modalScope !== undefined) {
      pickerSearchRef.current?.focus();
    }
  }, [modalKind, modalScope]);
  const [pickerNotice, setPickerNotice] = useState<string>();
  const [toast, setToast] = useState<string>();
  const [pendingFocus, setPendingFocus] = useState<{
    readonly scope: DraftScope;
    readonly field: string;
  }>();
  const [refreshing, setRefreshing] = useState(false);

  const clearToast = useCallback(() => {
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = undefined;
    }
    setToast(undefined);
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(undefined);
    }, 3600);
  }, []);

  useEffect(
    () => () => {
      if (toastTimerRef.current !== undefined) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (pendingFocus === undefined) return;
    const root = stageRef.current;
    if (root === null) return;
    const elements = root.querySelectorAll<HTMLElement>("[data-mc-scope][data-mc-field]");
    for (const element of elements) {
      if (
        element.dataset.mcScope === pendingFocus.scope &&
        element.dataset.mcField === pendingFocus.field
      ) {
        if (typeof element.scrollIntoView === "function") {
          element.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        element.focus({ preventScroll: true });
        break;
      }
    }
    setPendingFocus(undefined);
  }, [pendingFocus]);

  useEffect(() => {
    if (modal === undefined) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModal(undefined);
        setPickerNotice(undefined);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [modal]);

  const loadCatalogModels = useCallback(
    async (providerId: string): Promise<readonly PiModelCatalogModelDto[]> => {
      const cached = catalogCacheRef.current.get(providerId);
      if (cached !== undefined) return cached;
      // 后端目录查询接口 limit 上限为 100；超大目录（如 OpenRouter）命中上限时用同源本地目录补全以便完整检索。
      const remoteItems = await api.findPiModelCatalogModels({ providerId, limit: 100 });
      const expectedCount = catalogById.get(providerId)?.modelCount ?? 0;
      let items = remoteItems;
      if (remoteItems.length >= 100 && expectedCount > remoteItems.length) {
        const localItems = findLocalPiModelCatalogModels({
          providerId,
          limit: Math.max(expectedCount, 1_000),
        });
        if (localItems.length > remoteItems.length) {
          items = localItems;
        }
      }
      catalogCacheRef.current.set(providerId, items);
      setCatalogModelsByProvider((previous) => ({ ...previous, [providerId]: items }));
      return items;
    },
    [api, catalogById],
  );

  // 首次空状态自动展开 DeepSeek（若目录不含 deepseek 则退回首个内置供应商）。
  const defaultFirstRunProvider = useMemo(
    () => catalogById.get("deepseek") ?? sortedCatalogProviders[0],
    [catalogById, sortedCatalogProviders],
  );

  useEffect(() => {
    if (!revisionsLoaded || controlUnavailable) return;
    if (providers.length > 0) {
      setFirstRunDraft(undefined);
      setFirstRunDismissed(false);
      firstRunPopulatedForRef.current = undefined;
      return;
    }
    if (firstRunDismissed || adding || defaultFirstRunProvider === undefined) return;
    const targetProvider = defaultFirstRunProvider;
    const pickModels = (models: readonly PiModelCatalogModelDto[]) =>
      (targetProvider.modelCount > LARGE_CATALOG_THRESHOLD
        ? models.filter((item) =>
            pickInitialLargeCatalogIds(targetProvider.providerId, models).has(item.id),
          )
        : models
      ).slice(0, MAX_PROVIDER_MODELS);
    const cached = catalogCacheRef.current.get(targetProvider.providerId);
    const shouldSeedFromCache =
      cached !== undefined && firstRunPopulatedForRef.current !== targetProvider.providerId;
    if (shouldSeedFromCache) {
      firstRunPopulatedForRef.current = targetProvider.providerId;
    }
    const cachedSelection = shouldSeedFromCache ? pickModels(cached) : undefined;
    setFirstRunDraft((current) => {
      if (current !== undefined && current.providerKey === targetProvider.providerId) {
        if (cachedSelection !== undefined && current.models.length === 0) {
          return {
            ...current,
            models: cachedSelection.map((model) =>
              rowFromCatalogModel(model, targetProvider.protocol),
            ),
          };
        }
        return current;
      }
      return createCatalogDraft(
        targetProvider,
        cachedSelection ?? [],
        overviewGenerationRef.current,
        true,
      );
    });
    if (cached !== undefined) {
      setCatalogBusy(false);
      return;
    }
    let cancelled = false;
    setCatalogBusy(true);
    void loadCatalogModels(targetProvider.providerId)
      .then((models) => {
        if (cancelled) return;
        if (firstRunPopulatedForRef.current === targetProvider.providerId) return;
        firstRunPopulatedForRef.current = targetProvider.providerId;
        const selected = pickModels(models).map((model) =>
          rowFromCatalogModel(model, targetProvider.protocol),
        );
        setFirstRunDraft((current) => {
          if (current === undefined || current.providerKey !== targetProvider.providerId) {
            return current;
          }
          if (current.models.length > 0) return current;
          return { ...current, models: selected };
        });
      })
      .catch(() => {
        // 目录拉取失败时保留首次卡片，允许管理员手动添加模型。
      })
      .finally(() => {
        if (!cancelled) setCatalogBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    revisionsLoaded,
    controlUnavailable,
    providers.length,
    firstRunDismissed,
    adding,
    defaultFirstRunProvider,
    loadCatalogModels,
  ]);

  // 同步尚未填写内容的新建草稿 expectedGeneration（避免在首次加载 overview 完成前拿到 0）。
  useEffect(() => {
    if (overview === undefined) return;
    const generation = overview.generation;
    setFirstRunDraft((current) => {
      if (current === undefined || current.apiKeyInput !== "" || current.banner !== undefined) {
        return current;
      }
      return current.expectedGeneration === generation
        ? current
        : { ...current, expectedGeneration: generation };
    });
    setCustomDraft((current) => {
      if (
        current.displayName !== "" ||
        current.baseUrl !== "" ||
        current.apiKeyInput !== "" ||
        current.models.length > 0 ||
        current.banner !== undefined
      ) {
        return current;
      }
      return current.expectedGeneration === generation
        ? current
        : { ...current, expectedGeneration: generation };
    });
  }, [overview]);

  const isEmpty = revisionsLoaded && providers.length === 0;
  const activeModel = overview?.activeModel;

  const enabledGroups = useMemo(
    () =>
      latestModelRevisions(
        revisions.filter((revision) => revision.configuration.credentialConfigured),
      )
        .filter((revision) => !isSecretLikeProviderKey(revision.configuration.providerKey))
        .map((revision) => ({
          revision,
          models: revision.configuration.models.filter((model) => model.enabled),
        }))
        .filter((group) => group.models.length > 0),
    [revisions],
  );
  const totalEnabledModels = useMemo(
    () => enabledGroups.reduce((sum, group) => sum + group.models.length, 0),
    [enabledGroups],
  );

  const activeDefaultOptionValue =
    activeModel === undefined
      ? ""
      : JSON.stringify([
          activeModel.configuration.providerKey,
          activeModel.configuration.defaultModelId,
        ]);
  const activeDefaultStillInLatest =
    activeModel === undefined
      ? false
      : enabledGroups.some(
          (group) =>
            group.revision.configuration.providerKey === activeModel.configuration.providerKey &&
            group.models.some((model) => model.id === activeModel.configuration.defaultModelId),
        );

  const defaultModelOption = (
    configuration: ModelProviderRevisionDto["configuration"],
    modelId: string,
    modelLabel: string,
  ) => {
    const { providerKey, displayName } = configuration;
    const title = `${displayName} / ${modelLabel}`;
    return {
      value: JSON.stringify([providerKey, modelId]),
      title,
      label: (
        <span className="mc-model-option">
          <ModelProviderIcon
            className="mc-model-option-mark"
            providerKey={providerKey}
            displayName={displayName}
            isCustom={!catalogById.has(providerKey)}
          />
          <span className="mc-model-option-label">{title}</span>
        </span>
      ),
    };
  };

  const updateDraftByScope = useCallback(
    (scope: DraftScope, updater: (current: ProviderDraft) => ProviderDraft) => {
      if (scope === "edit") {
        if (isEmpty && firstRunDraft !== undefined && editingKey === undefined) {
          setFirstRunDraft((current) => (current === undefined ? current : updater(current)));
        } else {
          setEditDraft((current) => (current === undefined ? current : updater(current)));
        }
        return;
      }
      if (scope === "add-catalog") {
        setCatalogDraft((current) => (current === undefined ? current : updater(current)));
        return;
      }
      setCustomDraft((current) => updater(current));
    },
    [isEmpty, firstRunDraft, editingKey],
  );

  const getDraftByScope = useCallback(
    (scope: DraftScope): ProviderDraft | undefined => {
      if (scope === "edit") {
        return isEmpty && editingKey === undefined ? firstRunDraft : editDraft;
      }
      if (scope === "add-catalog") return catalogDraft;
      return customDraft;
    },
    [isEmpty, editingKey, firstRunDraft, editDraft, catalogDraft, customDraft],
  );
  const latestDraftByScope = useRef(getDraftByScope);
  useLayoutEffect(() => {
    latestDraftByScope.current = getDraftByScope;
  }, [getDraftByScope]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setTopBanner(undefined);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleReloadCard = async (scope: DraftScope) => {
    setRefreshing(true);
    try {
      const refreshed = await onRefresh();
      const refreshedList = refreshed.modelProviders ?? revisions;
      const nextGeneration = refreshed.overview?.generation ?? overview?.generation ?? 0;
      if (scope === "edit" && editingKey !== undefined) {
        const latest = latestModelRevisions(refreshedList).find(
          (item) => item.configuration.providerKey === editingKey,
        );
        if (latest !== undefined) {
          setEditDraft(
            createSavedDraft(
              latest,
              catalogById.get(latest.configuration.providerKey),
              nextGeneration,
              t,
            ),
          );
          showToast(t("loadedLatestOf", latest.configuration.displayName));
        } else {
          setEditingKey(undefined);
          setEditDraft(undefined);
          showToast(t("providerDeletedByOther"));
        }
      } else {
        updateDraftByScope(scope, (current) => ({
          ...current,
          expectedGeneration: nextGeneration,
          banner: undefined,
        }));
        showToast(t("refreshedConfirmSave"));
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenEdit = useCallback(
    (revision: ModelProviderRevisionDto) => {
      if (isSecretLikeProviderKey(revision.configuration.providerKey)) return;
      clearToast();
      setAdding(false);
      setTopBanner(undefined);
      const providerKey = revision.configuration.providerKey;
      const cat = catalogById.get(providerKey);
      setEditingKey(providerKey);
      setEditDraft(createSavedDraft(revision, cat, overview?.generation ?? 0, t));
      if (cat !== undefined && cat.modelCount <= LARGE_CATALOG_THRESHOLD) {
        void loadCatalogModels(cat.providerId).catch(() => undefined);
      }
    },
    [catalogById, clearToast, loadCatalogModels, overview?.generation, t],
  );

  const openedCredentialTarget = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!credentialTarget || openedCredentialTarget.current === credentialTarget || !overview)
      return;
    const params = new URLSearchParams(credentialTarget);
    const draft = revisions.find(
      (item) =>
        item.configuration.providerKey === params.get("provider") &&
        String(item.revision) === params.get("revision") &&
        !item.configuration.credentialConfigured &&
        item.status === "draft",
    );
    if (draft === undefined) return;
    openedCredentialTarget.current = credentialTarget;
    handleOpenEdit(draft);
  }, [credentialTarget, handleOpenEdit, overview, revisions]);

  const handleStartAdd = () => {
    clearToast();
    setEditingKey(undefined);
    setEditDraft(undefined);
    setFirstRunDismissed(true);
    setAdding(true);
    setCustomDraft((current) => ({
      ...current,
      expectedGeneration: overview?.generation ?? current.expectedGeneration,
    }));
  };

  const handleCancelAdd = () => {
    setAdding(false);
    if (providers.length === 0) {
      setFirstRunDismissed(false);
    }
  };

  const handlePickCatalogProvider = async (provider: PiModelCatalogProviderDto) => {
    setCatalogBusy(true);
    const generation = overview?.generation ?? 0;
    const isLarge = provider.modelCount > LARGE_CATALOG_THRESHOLD;
    try {
      const models = await loadCatalogModels(provider.providerId);
      if (isLarge) {
        const initialIds = pickInitialLargeCatalogIds(provider.providerId, models);
        const picked = models.filter((item) => initialIds.has(item.id));
        setCatalogDraft(
          createCatalogDraft(provider, picked, generation, providers.length === 0, t),
        );
        setPickerNotice(undefined);
        setModal({
          kind: "catalog-pick",
          scope: "add-catalog",
          providerId: provider.providerId,
          displayName: provider.displayName,
          totalCount: Math.max(provider.modelCount, models.length),
          search: "",
          items: models.map((item) => ({
            id: item.id,
            name: item.name,
            protocol: item.api !== provider.protocol ? item.api : undefined,
            reasoning: item.reasoning,
            supportsImages: item.input.includes("image"),
            contextWindow: item.contextWindow,
            maxTokens: item.maxTokens,
            pricing: item.pricing,
            checked: initialIds.has(item.id),
          })),
        });
      } else {
        setCatalogDraft(
          createCatalogDraft(provider, models, generation, providers.length === 0, t),
        );
      }
    } catch {
      setCatalogDraft(createCatalogDraft(provider, [], generation, providers.length === 0, t));
      showToast(t("builtinCatalogUnavailableManual"));
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleOpenCatalogPicker = async (scope: DraftScope) => {
    const draft = getDraftByScope(scope);
    if (draft?.catalogId === undefined) return;
    const provider = catalogById.get(draft.catalogId);
    if (provider === undefined) return;
    setCatalogBusy(true);
    try {
      const models = await loadCatalogModels(provider.providerId);
      const existingIds = new Set(draft.models.map((row) => row.id.trim()));
      setPickerNotice(undefined);
      setModal({
        kind: "catalog-pick",
        scope,
        providerId: provider.providerId,
        displayName: provider.displayName,
        totalCount: Math.max(provider.modelCount, models.length),
        search: "",
        items: models.map((item) => ({
          id: item.id,
          name: item.name,
          protocol: item.api !== draft.protocol ? item.api : undefined,
          reasoning: item.reasoning,
          supportsImages: item.input.includes("image"),
          contextWindow: item.contextWindow,
          maxTokens: item.maxTokens,
          pricing: item.pricing,
          checked: existingIds.has(item.id),
        })),
      });
    } catch {
      showToast(t("builtinCatalogUnavailable"));
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleDiscoverModels = async (scope: DraftScope, trigger: HTMLButtonElement) => {
    const draft = getDraftByScope(scope);
    if (draft === undefined) return;
    const urlCheck = validateBaseUrlInput(draft.baseUrl, t);
    if (!urlCheck.ok) {
      updateDraftByScope(scope, (current) => ({
        ...current,
        advancedOpen: !draft.isCustom || current.advancedOpen,
        errors: { ...current.errors, baseUrl: urlCheck.error },
        focusedField: "baseUrl",
      }));
      setPendingFocus({ scope, field: "baseUrl" });
      return;
    }
    const trimmedKey = draft.apiKeyInput.trim();
    const addressChanged =
      draft.sourceBaseUrl !== undefined &&
      !sameModelProviderBaseUrl(draft.sourceBaseUrl, urlCheck.value);
    const canReuseCredential =
      !draft.isNew &&
      draft.credentialConfigured &&
      draft.sourceRevision !== undefined &&
      draft.providerKey !== "" &&
      !addressChanged;
    if (trimmedKey === "" && !canReuseCredential) {
      updateDraftByScope(scope, (current) => ({
        ...current,
        replacingKey: true,
        errors: {
          ...current.errors,
          apiKey: addressChanged
            ? modelDiscoveryCopy(t).addressChanged
            : modelDiscoveryCopy(t).keyRequired,
        },
        focusedField: "apiKey",
      }));
      setPendingFocus({ scope, field: "apiKey" });
      return;
    }
    if (trimmedKey !== "") {
      const keyCheck = validateApiKeyInput(trimmedKey, false, t);
      if (!keyCheck.ok) {
        updateDraftByScope(scope, (current) => ({
          ...current,
          errors: { ...current.errors, apiKey: keyCheck.error },
          focusedField: "apiKey",
        }));
        setPendingFocus({ scope, field: "apiKey" });
        return;
      }
    }
    if (api.discoverModelProviderModels === undefined) {
      updateDraftByScope(scope, (current) => ({
        ...current,
        discoverError: {
          title: modelDiscoveryCopy(t).unavailable,
          detail: modelDiscoveryCopy(t).manualFallback,
        },
      }));
      return;
    }
    const matchingDraft = () => {
      const current = latestDraftByScope.current(scope);
      if (
        !trigger.isConnected ||
        current === undefined ||
        current.providerKey !== draft.providerKey ||
        current.sourceRevision !== draft.sourceRevision ||
        current.protocol !== draft.protocol ||
        !sameModelProviderBaseUrl(current.baseUrl, urlCheck.value) ||
        current.apiKeyInput.trim() !== trimmedKey
      )
        return undefined;
      return current;
    };
    setDiscoverBusy(true);
    updateDraftByScope(scope, (current) => ({ ...current, discoverError: undefined }));
    try {
      const result = await api.discoverModelProviderModels({
        ...(draft.providerKey !== "" ? { providerKey: draft.providerKey } : {}),
        protocol: draft.protocol,
        baseUrl: urlCheck.value,
        ...(trimmedKey !== ""
          ? { apiKey: trimmedKey }
          : {
              providerKey: draft.providerKey,
              reuseCredentialFromRevision: draft.sourceRevision as number,
            }),
      });
      const current = matchingDraft();
      if (current === undefined) return;
      if (result.items.length === 0) {
        updateDraftByScope(scope, (current) => ({
          ...current,
          discoverError: {
            title: modelDiscoveryCopy(t).empty,
            detail: modelDiscoveryCopy(t).manualFallback,
          },
        }));
        return;
      }
      const precheckAll = current.models.length === 0 && result.items.length <= 5;
      setPickerNotice(undefined);
      setPickerVisibleCount(PICKER_PAGE_SIZE);
      setModal({
        kind: "discover",
        scope,
        search: "",
        items: result.items.map((item) => ({
          id: item.id,
          name: item.name || item.id,
          protocol:
            item.protocol !== undefined && item.protocol !== result.protocol
              ? item.protocol
              : undefined,
          reasoning: item.reasoning ?? false,
          supportsImages: item.input?.includes("image") ?? false,
          contextWindow: item.contextWindow,
          maxTokens: item.maxTokens,
          pricing: item.pricing,
          checked: precheckAll,
        })),
      });
    } catch (reason) {
      if (matchingDraft() === undefined) return;
      clearToast();
      if (isWriteDiscarded(reason)) return;
      updateDraftByScope(scope, (current) => ({
        ...current,
        discoverError: formatDiscoverFailure(adminErrorMessage(reason, t), t),
      }));
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleApplyPicker = () => {
    if (modal === undefined) return;
    const draft = getDraftByScope(modal.scope);
    if (draft === undefined) {
      setModal(undefined);
      return;
    }
    const existingById = new Map(draft.models.map((row) => [row.id.trim(), row]));
    const modalIds = new Set(modal.items.map((item) => item.id));
    const isDiscover = modal.kind === "discover";
    const picked = modal.items.filter(
      (item) => item.checked && (!isDiscover || !existingById.has(item.id)),
    );
    if (picked.length === 0) return;
    const manualExtras = isDiscover
      ? draft.models
      : draft.models.filter((row) => row.id.trim() !== "" && !modalIds.has(row.id.trim()));
    const availableSlots = Math.max(0, MAX_PROVIDER_MODELS - manualExtras.length);
    if (picked.length > availableSlots) {
      setPickerNotice(modelDiscoveryCopy(t).limit(MAX_PROVIDER_MODELS, availableSlots));
      return;
    }

    const nextPickedRows: EditableModelRow[] = picked.map((item) => {
      const existing = existingById.get(item.id);
      if (existing !== undefined) return existing;
      const maxTokens = Math.min(
        item.maxTokens ?? DEFAULT_MANUAL_MAX_TOKENS,
        item.contextWindow ?? DEFAULT_MANUAL_CONTEXT_WINDOW,
      );
      return {
        uid: nextUid("pick"),
        id: item.id,
        name: item.name,
        protocol:
          item.protocol !== undefined && item.protocol !== draft.protocol
            ? item.protocol
            : undefined,
        enabled: true,
        reasoning: item.reasoning,
        supportsImages: item.supportsImages,
        contextWindow:
          item.contextWindow === undefined ? "" : formatTokenEditable(item.contextWindow),
        maxTokens:
          item.maxTokens === undefined && maxTokens === DEFAULT_MANUAL_MAX_TOKENS
            ? ""
            : formatTokenEditable(maxTokens),
        currency: item.pricing?.currency ?? "USD",
        inputPrice:
          item.pricing?.inputPerMillion === undefined ? "" : String(item.pricing.inputPerMillion),
        outputPrice:
          item.pricing?.outputPerMillion === undefined ? "" : String(item.pricing.outputPerMillion),
        cacheReadPrice:
          item.pricing?.cacheReadPerMillion === undefined
            ? ""
            : String(item.pricing.cacheReadPerMillion),
        pricingFromCatalog: item.pricing !== undefined,
      };
    });

    const combined = isDiscover
      ? [...manualExtras, ...nextPickedRows]
      : [...nextPickedRows, ...manualExtras];
    updateDraftByScope(modal.scope, (current) => {
      const nextErrors = { ...current.errors };
      delete nextErrors.models;
      return {
        ...current,
        models: combined,
        modelsOpen: true,
        errors: nextErrors,
      };
    });
    setModal(undefined);
    setPickerNotice(undefined);
    showToast(
      isDiscover
        ? modelDiscoveryCopy(t).addedToDraft(nextPickedRows.length)
        : t("draftModelsUpdated", combined.length),
    );
  };

  const handleSaveDraft = async (scope: DraftScope, event?: FormEvent) => {
    event?.preventDefault();
    if (savingScope !== undefined || overview === undefined) return;
    const draft = getDraftByScope(scope);
    if (draft === undefined) return;
    const { valid, nextDraft } = validateProviderDraft(draft, t);
    updateDraftByScope(scope, () => nextDraft);
    if (!valid) {
      if (nextDraft.focusedField !== undefined) {
        setPendingFocus({ scope, field: nextDraft.focusedField });
      }
      return;
    }

    const modelsPayload = buildModelsPayload(nextDraft.models, nextDraft.protocol, t);
    const providerKey = nextDraft.isNew
      ? nextDraft.providerKey || buildCustomProviderKey(nextDraft.displayName, existingProviderKeys)
      : nextDraft.providerKey;
    const isFirstProvider = providers.length === 0;
    const isEditingActiveProvider =
      !nextDraft.isNew && activeModel?.configuration.providerKey === providerKey;
    const shouldActivate = nextDraft.isNew
      ? isFirstProvider || activeModel === undefined || nextDraft.setAsDefault
      : isEditingActiveProvider;
    const preserveActive =
      !shouldActivate &&
      activeModel !== undefined &&
      activeModel.configuration.providerKey !== providerKey
        ? activeModel
        : undefined;
    const preferredDefaultId = isEditingActiveProvider
      ? activeModel?.configuration.defaultModelId
      : nextDraft.sourceDefaultModelId;
    const defaultModelId = resolveSavedDefaultModelId(modelsPayload, preferredDefaultId);
    const trimmedKey = nextDraft.apiKeyInput.trim();

    const payload: SaveModelProviderConfigurationRequest = {
      expectedGeneration: nextDraft.expectedGeneration,
      providerKey,
      displayName: nextDraft.displayName.trim(),
      protocol: nextDraft.protocol,
      baseUrl: nextDraft.baseUrl.trim(),
      defaultModelId,
      models: modelsPayload,
      ...(trimmedKey !== ""
        ? { apiKey: trimmedKey }
        : nextDraft.sourceRevision !== undefined
          ? { reuseCredentialFromRevision: nextDraft.sourceRevision }
          : {}),
    };

    setSavingScope(scope);
    setTopBanner(undefined);
    try {
      const saveResult = await onSaveProvider(
        payload,
        preserveActive === undefined ? undefined : { preserveActive },
      );
      const restoreDefaultError =
        "restoreDefaultError" in saveResult ? saveResult.restoreDefaultError : undefined;
      setLocalProbeFailures((previous) => {
        if (previous[providerKey] === undefined) return previous;
        const next = { ...previous };
        delete next[providerKey];
        return next;
      });
      setLocalProbeSuccesses((previous) => {
        if (previous[providerKey] === undefined) return previous;
        const next = { ...previous };
        delete next[providerKey];
        return next;
      });
      const firstEnabled = modelsPayload.find((item) => item.id === defaultModelId);
      const savedName = nextDraft.displayName.trim();
      if (scope === "edit") {
        setFirstRunDraft(undefined);
        setEditingKey(undefined);
        setEditDraft(undefined);
      } else if (scope === "add-catalog") {
        setCatalogDraft(undefined);
        setAdding(false);
      } else {
        setCustomDraft(createBlankCustomDraft((overview?.generation ?? 0) + 1));
        setAdding(false);
      }
      if (restoreDefaultError !== undefined) {
        setTopBanner({
          title: t("savedButRestoreDefaultError", savedName),
          detail: t("platformDefaultSwitchedTo", restoreDefaultError, savedName),
        });
      } else if (nextDraft.isNew) {
        showToast(
          isFirstProvider || activeModel === undefined
            ? t("savedAndDefaultSet", savedName, firstEnabled?.name ?? defaultModelId)
            : nextDraft.setAsDefault
              ? t("addedAndDefaultSwitched", savedName, firstEnabled?.name ?? defaultModelId)
              : t("addedModelsAvailable", savedName, modelsPayload.length),
        );
      } else {
        showToast(t("savedAppliesNextRequest", savedName));
      }
    } catch (reason) {
      clearToast();
      if (isWriteDiscarded(reason)) return;
      const updated = mapSaveErrorToDraft(nextDraft, reason, t);
      updateDraftByScope(scope, () => updated);
      if (updated.focusedField !== undefined) {
        setPendingFocus({ scope, field: updated.focusedField });
      }
    } finally {
      setSavingScope(undefined);
    }
  };

  const handleTestProvider = async (revision: ModelProviderRevisionDto) => {
    const providerKey = revision.configuration.providerKey;
    if (testingKeys.has(providerKey)) return;
    setTestingKeys((previous) => new Set([...previous, providerKey]));
    const startedAt = performance.now();
    try {
      const updated = await onProbeProvider(revision);
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
      const detail = t("testPassedMs", elapsedMs);
      setLocalProbeFailures((previous) => {
        if (previous[providerKey] === undefined) return previous;
        const next = { ...previous };
        delete next[providerKey];
        return next;
      });
      setLocalProbeSuccesses((previous) => ({
        ...previous,
        [providerKey]: { revision: updated.revision, detail },
      }));
      if (editingKey === providerKey) {
        setEditDraft((current) =>
          current?.banner?.title === t("connectionTestNotPassed")
            ? { ...current, banner: undefined }
            : current,
        );
      }
      showToast(`${revision.configuration.displayName} ${detail}`);
    } catch (reason) {
      if (isWriteDiscarded(reason)) return;
      const message = adminErrorMessage(reason, t);
      const concise = stripDefaultModelPrefix(message, "test") ?? message;
      setLocalProbeSuccesses((previous) => {
        if (previous[providerKey] === undefined) return previous;
        const next = { ...previous };
        delete next[providerKey];
        return next;
      });
      setLocalProbeFailures((previous) => ({
        ...previous,
        [providerKey]: {
          revision: revision.revision,
          detail: message,
        },
      }));
      if (editingKey === providerKey) {
        setEditDraft((current) =>
          current === undefined
            ? current
            : {
                ...current,
                banner: {
                  kind: "error",
                  title: t("connectionTestNotPassed"),
                  detail: concise,
                },
              },
        );
      }
      showToast(t("testNotPassedNamed", revision.configuration.displayName, concise));
    } finally {
      setTestingKeys((previous) => {
        const next = new Set(previous);
        next.delete(providerKey);
        return next;
      });
    }
  };

  const handleSwitchPlatformDefault = async (rawValue: string) => {
    if (rawValue === "" || overview === undefined || switchingDefault) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") {
      return;
    }
    const [providerKey, modelId] = parsed;
    if (
      activeModel?.configuration.providerKey === providerKey &&
      activeModel.configuration.defaultModelId === modelId
    ) {
      return;
    }
    const targetRevision = enabledGroups.find(
      ({ revision }) => revision.configuration.providerKey === providerKey,
    )?.revision;
    if (targetRevision === undefined) return;
    const targetModel = targetRevision.configuration.models.find(
      (item) => item.id === modelId && item.enabled,
    );
    if (targetModel === undefined) return;

    setSwitchingDefault(true);
    setTopBanner(undefined);
    try {
      if (targetRevision.configuration.defaultModelId === modelId) {
        await onActivateProvider(targetRevision);
      } else {
        const { credentialConfigured: _configured, ...restConfig } = targetRevision.configuration;
        await onSaveProvider({
          ...restConfig,
          defaultModelId: modelId,
          reuseCredentialFromRevision: targetRevision.revision,
          expectedGeneration: overview.generation,
        });
      }
      showToast(
        t(
          "defaultModelSwitched",
          targetRevision.configuration.displayName,
          targetModel.name || targetModel.id,
        ),
      );
    } catch (reason) {
      if (isWriteDiscarded(reason)) return;
      const detail = adminErrorMessage(reason, t);
      setTopBanner({
        title: detail.includes(t("compressionMaxOutput"))
          ? t("cannotSwitchDefaultConflict")
          : t("cannotSwitchDefault"),
        detail,
      });
    } finally {
      setSwitchingDefault(false);
    }
  };

  const updateModelField = (
    scope: DraftScope,
    uid: string,
    patch: Partial<EditableModelRow>,
    clearErrorKeys?: readonly string[],
  ) => {
    updateDraftByScope(scope, (current) => {
      const nextModels = current.models.map((row) =>
        row.uid === uid ? { ...row, ...patch } : row,
      );
      if (clearErrorKeys === undefined || clearErrorKeys.length === 0) {
        return { ...current, models: nextModels };
      }
      let mutableErrors: Record<string, string> | undefined;
      for (const key of clearErrorKeys) {
        if ((mutableErrors ?? current.errors)[key] !== undefined) {
          mutableErrors ??= { ...current.errors };
          delete mutableErrors[key];
        }
      }
      return { ...current, models: nextModels, errors: mutableErrors ?? current.errors };
    });
  };

  const renderModelRow = (
    draft: ProviderDraft,
    model: EditableModelRow,
    index: number,
    scope: DraftScope,
  ) => {
    const expanded = Boolean(draft.expandedRows[model.uid]);
    const priceOpen = Boolean(draft.pricingOpen[model.uid]);
    const rowErr = hasRowError(draft.errors, model.uid);
    const idField = `model:${model.uid}:id`;
    const nameField = `model:${model.uid}:name`;
    const ctxField = `model:${model.uid}:contextWindow`;
    const maxField = `model:${model.uid}:maxTokens`;
    const curField = `model:${model.uid}:currency`;
    const inputPriceField = `model:${model.uid}:inputPrice`;
    const outputPriceField = `model:${model.uid}:outputPrice`;
    const cachePriceField = `model:${model.uid}:cacheReadPrice`;
    const idErr = draft.errors[idField];
    const nameErr = draft.errors[nameField];
    const ctxErr = draft.errors[ctxField];
    const maxErr = draft.errors[maxField];
    const pricingErr =
      draft.errors[curField] ??
      draft.errors[inputPriceField] ??
      draft.errors[outputPriceField] ??
      draft.errors[cachePriceField];
    const onlyOne = draft.models.length <= 1;
    const displayId = model.id.trim() || t("newModelN", index + 1);
    const displayName =
      model.name.trim() !== "" && model.name.trim() !== model.id.trim() ? model.name.trim() : "";
    const summary = resolveModelRowSummary(model, t);
    const showSwitch = !draft.isNew || draft.models.length > 1;
    const catMeta = draft.catalogId === undefined ? undefined : catalogById.get(draft.catalogId);
    const hasProtocolOverride = model.protocol !== undefined && model.protocol !== draft.protocol;
    const showProtocolOverrideSelect =
      draft.isCustom || (catMeta?.protocols.length ?? 0) > 1 || hasProtocolOverride;

    const toggleExpanded = () => {
      updateDraftByScope(scope, (current) => ({
        ...current,
        expandedRows: { ...current.expandedRows, [model.uid]: !expanded },
      }));
    };

    return (
      <div
        key={model.uid}
        className={`mc-model-row${expanded ? " is-expanded" : ""}${model.enabled ? "" : " is-disabled-model"}${rowErr ? " is-invalid" : ""}`}
      >
        <div className="mc-model-row-head">
          <button
            type="button"
            className="mc-model-row-trigger"
            aria-expanded={expanded}
            onClick={toggleExpanded}
          >
            <span className="mc-model-row-id" title={displayId}>
              {displayId}
            </span>
            {displayName !== "" && (
              <span className="mc-model-row-name" title={displayName}>
                {displayName}
              </span>
            )}
            {hasProtocolOverride && model.protocol !== undefined && (
              <span className="mc-tag mc-tag-muted mc-model-row-protocol">
                {modelProtocolOption(model.protocol, t).shortLabel}
              </span>
            )}
            {rowErr && <span className="mc-error-dot" title={t("modelHasErrors")} />}
          </button>
          <div className="mc-model-row-right">
            <span className={`mc-model-row-meta${summary.invalid ? " is-error-text" : ""}`}>
              {summary.text}
            </span>
            {showSwitch && (
              <label
                className="mc-mini-switch"
                title={model.enabled ? t("enabledClickToDisable") : t("disabledClickToEnable")}
              >
                <input
                  type="checkbox"
                  checked={model.enabled}
                  aria-label={t("enableModelN", displayId)}
                  onChange={(event) =>
                    updateModelField(scope, model.uid, { enabled: event.target.checked }, [
                      "models",
                    ])
                  }
                />
                <span className="mc-mini-switch-track" />
              </label>
            )}
            <button
              type="button"
              className="mc-row-icon-btn mc-row-chev"
              aria-expanded={expanded}
              aria-label={expanded ? t("collapseModelN", displayId) : t("expandModelN", displayId)}
              title={expanded ? t("collapse") : t("expandToEdit")}
              onClick={toggleExpanded}
            >
              <ChevronRightIcon />
            </button>
            <button
              type="button"
              className="mc-row-icon-btn is-danger"
              disabled={onlyOne}
              aria-label={t("deleteModelN", displayId)}
              title={onlyOne ? t("keepOneModel") : t("deleteModel")}
              onClick={() => {
                if (onlyOne) return;
                updateDraftByScope(scope, (current) => {
                  const nextExpanded = { ...current.expandedRows };
                  delete nextExpanded[model.uid];
                  const nextPricing = { ...current.pricingOpen };
                  delete nextPricing[model.uid];
                  const nextErrors: Record<string, string> = {};
                  for (const [key, value] of Object.entries(current.errors)) {
                    if (!key.startsWith(`model:${model.uid}:`) && key !== "models") {
                      nextErrors[key] = value;
                    }
                  }
                  return {
                    ...current,
                    models: current.models.filter((item) => item.uid !== model.uid),
                    expandedRows: nextExpanded,
                    pricingOpen: nextPricing,
                    errors: nextErrors,
                  };
                });
              }}
            >
              <TrashIcon />
            </button>
          </div>
        </div>

        {expanded && (
          <div className="mc-model-row-body">
            <div className="mc-form-grid-2">
              <div className="mc-field">
                <label className="mc-field-label" htmlFor={`${scope}-${model.uid}-id`}>
                  <span>
                    {t("modelIdLabel")}
                    <span className="mc-req">*</span>
                  </span>
                </label>
                <input
                  id={`${scope}-${model.uid}-id`}
                  className={`mc-input mc-input-sm mc-mono${idErr ? " is-invalid" : ""}${draft.focusedField === idField ? " is-focused-error" : ""}`}
                  data-mc-scope={scope}
                  data-mc-field={idField}
                  maxLength={255}
                  placeholder={t("modelIdPlaceholder")}
                  aria-invalid={idErr !== undefined}
                  aria-describedby={idErr ? `${scope}-${model.uid}-id-err` : undefined}
                  value={model.id}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateModelField(
                      scope,
                      model.uid,
                      { id: value },
                      value.trim() !== "" ? [idField] : undefined,
                    );
                  }}
                />
                <FieldError id={`${scope}-${model.uid}-id-err`} message={idErr} />
              </div>

              <div className="mc-field">
                <label className="mc-field-label" htmlFor={`${scope}-${model.uid}-name`}>
                  <span>{t("displayName")}</span>
                  <span className="mc-field-label-sub">{t("optional")}</span>
                </label>
                <input
                  id={`${scope}-${model.uid}-name`}
                  className={`mc-input mc-input-sm${nameErr ? " is-invalid" : ""}`}
                  data-mc-scope={scope}
                  data-mc-field={nameField}
                  maxLength={120}
                  placeholder={t("blankUsesModelId")}
                  aria-invalid={nameErr !== undefined}
                  value={model.name}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateModelField(
                      scope,
                      model.uid,
                      { name: value },
                      value.trim().length <= 120 ? [nameField] : undefined,
                    );
                  }}
                />
                <FieldError message={nameErr} />
              </div>
            </div>

            <div className="mc-form-grid-2">
              <div className="mc-field">
                <label className="mc-field-label" htmlFor={`${scope}-${model.uid}-ctx`}>
                  <span>{t("contextWindow")}</span>
                  <span className="mc-field-label-sub">{t("supportsKM")}</span>
                </label>
                <input
                  id={`${scope}-${model.uid}-ctx`}
                  className={`mc-input mc-input-sm mc-mono mc-tnum${ctxErr ? " is-invalid" : ""}${draft.focusedField === ctxField ? " is-focused-error" : ""}`}
                  data-mc-scope={scope}
                  data-mc-field={ctxField}
                  placeholder={t("blankDefault128k")}
                  aria-invalid={ctxErr !== undefined}
                  aria-describedby={ctxErr ? `${scope}-${model.uid}-ctx-err` : undefined}
                  value={model.contextWindow}
                  onChange={(event) => {
                    const value = event.target.value;
                    const parsed = parseTokenShorthand(value, DEFAULT_MANUAL_CONTEXT_WINDOW, t);
                    const maxParsed = parseTokenShorthand(
                      model.maxTokens,
                      DEFAULT_MANUAL_MAX_TOKENS,
                      t,
                    );
                    const clear: string[] = [];
                    if (parsed.ok) {
                      clear.push(ctxField);
                      if (maxParsed.ok && maxParsed.value <= parsed.value) clear.push(maxField);
                    }
                    updateModelField(scope, model.uid, { contextWindow: value }, clear);
                  }}
                  onBlur={() => {
                    const trimmed = model.contextWindow.trim();
                    if (trimmed === "") return;
                    const parsed = parseTokenShorthand(trimmed, undefined, t);
                    if (parsed.ok) {
                      const normalized = formatTokenEditable(parsed.value);
                      if (normalized !== model.contextWindow) {
                        updateModelField(scope, model.uid, { contextWindow: normalized });
                      }
                    }
                  }}
                />
                <div className="mc-chip-row">
                  <span className="mc-chip-row-label">{t("quickPick")}</span>
                  {CONTEXT_WINDOW_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className={`mc-cap-chip${model.contextWindow.trim().toUpperCase() === chip ? " is-active" : ""}`}
                      onClick={() =>
                        updateModelField(scope, model.uid, { contextWindow: chip }, [
                          ctxField,
                          maxField,
                        ])
                      }
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                {ctxErr ? (
                  <FieldError id={`${scope}-${model.uid}-ctx-err`} message={ctxErr} />
                ) : (
                  <p className="mc-field-hint mc-tnum">
                    {formatExactTokenHint(model.contextWindow, DEFAULT_MANUAL_CONTEXT_WINDOW, t)}
                  </p>
                )}
              </div>

              <div className="mc-field">
                <label className="mc-field-label" htmlFor={`${scope}-${model.uid}-max`}>
                  <span>{t("maxOutputTokens")}</span>
                  <span className="mc-field-label-sub">{t("supportsKM")}</span>
                </label>
                <input
                  id={`${scope}-${model.uid}-max`}
                  className={`mc-input mc-input-sm mc-mono mc-tnum${maxErr ? " is-invalid" : ""}${draft.focusedField === maxField ? " is-focused-error" : ""}`}
                  data-mc-scope={scope}
                  data-mc-field={maxField}
                  placeholder={t("blankDefault16k")}
                  aria-invalid={maxErr !== undefined}
                  aria-describedby={maxErr ? `${scope}-${model.uid}-max-err` : undefined}
                  value={model.maxTokens}
                  onChange={(event) => {
                    const value = event.target.value;
                    const parsed = parseTokenShorthand(value, DEFAULT_MANUAL_MAX_TOKENS, t);
                    const ctxParsed = parseTokenShorthand(
                      model.contextWindow,
                      DEFAULT_MANUAL_CONTEXT_WINDOW,
                      t,
                    );
                    updateModelField(
                      scope,
                      model.uid,
                      { maxTokens: value },
                      parsed.ok && (!ctxParsed.ok || parsed.value <= ctxParsed.value)
                        ? [maxField]
                        : undefined,
                    );
                  }}
                  onBlur={() => {
                    const trimmed = model.maxTokens.trim();
                    if (trimmed === "") return;
                    const parsed = parseTokenShorthand(trimmed, undefined, t);
                    if (parsed.ok) {
                      const normalized = formatTokenEditable(parsed.value);
                      if (normalized !== model.maxTokens) {
                        updateModelField(scope, model.uid, { maxTokens: normalized });
                      }
                    }
                  }}
                />
                <div className="mc-chip-row">
                  <span className="mc-chip-row-label">{t("quickPick")}</span>
                  {MAX_TOKENS_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className={`mc-cap-chip${model.maxTokens.trim().toUpperCase() === chip ? " is-active" : ""}`}
                      onClick={() =>
                        updateModelField(scope, model.uid, { maxTokens: chip }, [maxField])
                      }
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                {maxErr ? (
                  <FieldError id={`${scope}-${model.uid}-max-err`} message={maxErr} />
                ) : (
                  <p className="mc-field-hint mc-tnum">
                    {formatExactTokenHint(model.maxTokens, DEFAULT_MANUAL_MAX_TOKENS, t)}
                  </p>
                )}
              </div>
            </div>

            {showProtocolOverrideSelect && (
              <div className="mc-field">
                <label className="mc-field-label" htmlFor={`${scope}-${model.uid}-protocol`}>
                  <span>{t("modelApiProtocol")}</span>
                  <span className="mc-field-label-sub">{t("optionalOverride")}</span>
                </label>
                <select
                  id={`${scope}-${model.uid}-protocol`}
                  className="mc-select mc-select-sm"
                  value={hasProtocolOverride && model.protocol !== undefined ? model.protocol : ""}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    const nextProtocol =
                      nextValue !== "" &&
                      isModelProviderProtocol(nextValue) &&
                      nextValue !== draft.protocol
                        ? nextValue
                        : undefined;
                    updateModelField(scope, model.uid, { protocol: nextProtocol });
                  }}
                >
                  <option value="">
                    {t("followProviderProtocol", modelProtocolOption(draft.protocol, t).label)}
                  </option>
                  {MODEL_PROTOCOL_OPTIONS(t).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}（{option.endpointHint}）
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mc-caps-row">
              <div className="mc-caps-checks">
                <label className="mc-check-label is-locked" title={t("textInputDefault")}>
                  <input type="checkbox" checked disabled readOnly />
                  <span>{t("textInput")}</span>
                </label>
                <label className="mc-check-label">
                  <input
                    type="checkbox"
                    checked={model.supportsImages}
                    onChange={(event) =>
                      updateModelField(scope, model.uid, { supportsImages: event.target.checked })
                    }
                  />
                  <span>{t("imageInput")}</span>
                </label>
                <label className="mc-check-label">
                  <input
                    type="checkbox"
                    checked={model.reasoning}
                    onChange={(event) =>
                      updateModelField(scope, model.uid, { reasoning: event.target.checked })
                    }
                  />
                  <span>{t("reasoningModel")}</span>
                </label>
              </div>
              <button
                type="button"
                className={`mc-section-toggle is-subtle${priceOpen ? " is-open" : ""}`}
                aria-expanded={priceOpen}
                onClick={() =>
                  updateDraftByScope(scope, (current) => ({
                    ...current,
                    pricingOpen: { ...current.pricingOpen, [model.uid]: !priceOpen },
                  }))
                }
              >
                <span className="mc-chev">
                  <ChevronRightIcon />
                </span>
                <span>
                  {t("pricing")}
                  {model.pricingFromCatalog ? t("catalogReferencePriceParen") : t("optionalParen")}
                </span>
                {pricingErr !== undefined && (
                  <span className="mc-error-dot" title={t("priceInvalid")} />
                )}
              </button>
            </div>

            {priceOpen && (
              <div className="mc-pricing-subpanel">
                <div className="mc-pricing-hint">
                  <span>{t("pricingHint")}</span>
                  {model.pricingFromCatalog && (
                    <span className="mc-tag mc-tag-brand">{t("catalogPriceEditable")}</span>
                  )}
                </div>
                <div className="mc-form-grid-4">
                  <div className="mc-field">
                    <label
                      className="mc-field-label is-subtle"
                      htmlFor={`${scope}-${model.uid}-cur`}
                    >
                      {t("currency")}
                    </label>
                    <input
                      id={`${scope}-${model.uid}-cur`}
                      className={`mc-input mc-input-sm mc-mono${draft.errors[curField] ? " is-invalid" : ""}`}
                      data-mc-scope={scope}
                      data-mc-field={curField}
                      maxLength={3}
                      value={model.currency}
                      onChange={(event) => {
                        const value = event.target.value.toUpperCase();
                        updateModelField(
                          scope,
                          model.uid,
                          { currency: value, pricingFromCatalog: false },
                          /^[A-Z]{3}$/u.test(value.trim()) ? [curField] : undefined,
                        );
                      }}
                    />
                  </div>
                  <div className="mc-field">
                    <label
                      className="mc-field-label is-subtle"
                      htmlFor={`${scope}-${model.uid}-in`}
                    >
                      {t("inputPrice")}
                    </label>
                    <input
                      id={`${scope}-${model.uid}-in`}
                      className={`mc-input mc-input-sm mc-mono mc-tnum${draft.errors[inputPriceField] ? " is-invalid" : ""}`}
                      data-mc-scope={scope}
                      data-mc-field={inputPriceField}
                      inputMode="decimal"
                      placeholder="—"
                      value={model.inputPrice}
                      onChange={(event) => {
                        const value = event.target.value;
                        updateModelField(
                          scope,
                          model.uid,
                          { inputPrice: value, pricingFromCatalog: false },
                          validatePriceInput(value, t("inputPrice"), t) === undefined
                            ? [inputPriceField]
                            : undefined,
                        );
                      }}
                    />
                  </div>
                  <div className="mc-field">
                    <label
                      className="mc-field-label is-subtle"
                      htmlFor={`${scope}-${model.uid}-out`}
                    >
                      {t("outputPrice")}
                    </label>
                    <input
                      id={`${scope}-${model.uid}-out`}
                      className={`mc-input mc-input-sm mc-mono mc-tnum${draft.errors[outputPriceField] ? " is-invalid" : ""}`}
                      data-mc-scope={scope}
                      data-mc-field={outputPriceField}
                      inputMode="decimal"
                      placeholder="—"
                      value={model.outputPrice}
                      onChange={(event) => {
                        const value = event.target.value;
                        updateModelField(
                          scope,
                          model.uid,
                          { outputPrice: value, pricingFromCatalog: false },
                          validatePriceInput(value, t("outputPrice"), t) === undefined
                            ? [outputPriceField]
                            : undefined,
                        );
                      }}
                    />
                  </div>
                  <div className="mc-field">
                    <label
                      className="mc-field-label is-subtle"
                      htmlFor={`${scope}-${model.uid}-cache`}
                    >
                      {t("cacheRead")}
                    </label>
                    <input
                      id={`${scope}-${model.uid}-cache`}
                      className={`mc-input mc-input-sm mc-mono mc-tnum${draft.errors[cachePriceField] ? " is-invalid" : ""}`}
                      data-mc-scope={scope}
                      data-mc-field={cachePriceField}
                      inputMode="decimal"
                      placeholder="—"
                      value={model.cacheReadPrice}
                      onChange={(event) => {
                        const value = event.target.value;
                        updateModelField(
                          scope,
                          model.uid,
                          { cacheReadPrice: value, pricingFromCatalog: false },
                          validatePriceInput(value, t("cacheReadPrice"), t) === undefined
                            ? [cachePriceField]
                            : undefined,
                        );
                      }}
                    />
                  </div>
                </div>
                <FieldError message={pricingErr} />
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderApiKeyField = (draft: ProviderDraft, scope: DraftScope) => {
    const err = draft.errors.apiKey;
    const keyRequired = draft.isNew || !draft.credentialConfigured;
    if (!draft.isNew && draft.credentialConfigured && !draft.replacingKey) {
      return (
        <div className="mc-field">
          <div className="mc-field-label">
            <span>API Key</span>
            <span className="mc-field-label-sub">{t("storedEncryptedNotShown")}</span>
          </div>
          <div className="mc-secret-masked-row">
            <span className="mc-secret-masked-value">
              <LockIcon />
              <span>{t("storedEncryptedMasked")}</span>
            </span>
            <button
              type="button"
              className="mc-btn mc-btn-xs mc-btn-ghost"
              onClick={() => {
                updateDraftByScope(scope, (current) => ({
                  ...current,
                  replacingKey: true,
                  apiKeyInput: "",
                }));
                setPendingFocus({ scope, field: "apiKey" });
              }}
            >
              {t("replace")}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="mc-field">
        <label className="mc-field-label" htmlFor={`${scope}-apiKey`}>
          <span>API Key {keyRequired && <span className="mc-req">*</span>}</span>
          {!draft.isNew && draft.credentialConfigured && (
            <button
              type="button"
              className="mc-text-link-btn"
              onClick={() =>
                updateDraftByScope(scope, (current) => {
                  const nextErrors = { ...current.errors };
                  delete nextErrors.apiKey;
                  return {
                    ...current,
                    replacingKey: false,
                    apiKeyInput: "",
                    errors: nextErrors,
                  };
                })
              }
            >
              {t("keepExistingKey")}
            </button>
          )}
        </label>
        <div className="mc-secret-input-wrap">
          <input
            id={`${scope}-apiKey`}
            type={draft.showKey ? "text" : "password"}
            autoComplete="new-password"
            spellCheck={false}
            maxLength={8192}
            className={`mc-input${err ? " is-invalid" : ""}${draft.focusedField === "apiKey" ? " is-focused-error" : ""}`}
            data-mc-scope={scope}
            data-mc-field="apiKey"
            aria-invalid={err !== undefined}
            aria-describedby={err ? `${scope}-apiKey-err` : undefined}
            placeholder={keyRequired ? t("pasteProviderApiKey") : t("enterNewKeyToReplace")}
            value={draft.apiKeyInput}
            onChange={(event) => {
              const value = event.target.value;
              updateDraftByScope(scope, (current) => {
                if (
                  current.errors.apiKey !== undefined &&
                  validateApiKeyInput(value, keyRequired, t).ok
                ) {
                  const nextErrors: Record<string, string> = { ...current.errors };
                  delete nextErrors.apiKey;
                  return { ...current, apiKeyInput: value, errors: nextErrors };
                }
                return { ...current, apiKeyInput: value };
              });
            }}
            onBlur={() => {
              const trimmed = draft.apiKeyInput.trim();
              if (trimmed !== draft.apiKeyInput) {
                updateDraftByScope(scope, (current) => ({ ...current, apiKeyInput: trimmed }));
              }
            }}
          />
          <button
            type="button"
            className="mc-secret-eye-btn"
            aria-label={draft.showKey ? t("hideApiKey") : t("showApiKey")}
            title={draft.showKey ? t("hide") : t("show")}
            onClick={() =>
              updateDraftByScope(scope, (current) => ({ ...current, showKey: !current.showKey }))
            }
          >
            {draft.showKey ? <EyeOffIcon /> : <EyeIcon />}
          </button>
        </div>
        {err ? (
          <FieldError id={`${scope}-apiKey-err`} message={err} />
        ) : (
          <p className="mc-field-hint">{t("keyEncryptedNote")}</p>
        )}
      </div>
    );
  };

  const renderEditorForm = (
    draft: ProviderDraft,
    scope: DraftScope,
    options: {
      readonly showHeader?: boolean;
      readonly firstRun?: boolean;
      readonly backToCatalog?: boolean;
      readonly savedRevision?: ModelProviderRevisionDto;
    } = {},
  ) => {
    const catMeta = draft.catalogId === undefined ? undefined : catalogById.get(draft.catalogId);
    const isLargeCatalog = (catMeta?.modelCount ?? 0) > LARGE_CATALOG_THRESHOLD;
    const loadedCatModels =
      draft.catalogId === undefined ? undefined : catalogModelsByProvider[draft.catalogId];
    const currentModelIds = new Set(draft.models.map((item) => item.id.trim()));
    const hasUnaddedCatalogModels =
      catMeta !== undefined &&
      (isLargeCatalog ||
        (loadedCatModels === undefined
          ? draft.models.length < catMeta.modelCount
          : loadedCatModels.some((item) => !currentModelIds.has(item.id))));

    const modelErr = hasModelSectionError(draft.errors);
    const advErr = hasAdvancedError(draft);
    const enabledCount = draft.models.filter((item) => item.enabled).length;
    const hasPricingFromCatalog = draft.models.some((item) => item.pricingFromCatalog);
    const firstEnabledModel = draft.models.find((item) => item.enabled);
    const firstEnabledLabel =
      firstEnabledModel?.name.trim() || firstEnabledModel?.id.trim() || t("firstEnabledModel");
    const isEditingActiveProvider =
      !draft.isNew && activeModel?.configuration.providerKey === draft.providerKey;
    const isSaving = savingScope === scope;
    const isTesting = !draft.isNew && testingKeys.has(draft.providerKey);
    const testNeedsSave =
      !draft.isNew &&
      options.savedRevision !== undefined &&
      hasUnsavedConnectionChanges(draft, options.savedRevision);

    const modelMetaText =
      draft.models.length === 0
        ? catalogBusy && !draft.isCustom
          ? t("loadingCatalog")
          : t("notAddedYet")
        : draft.isNew && hasPricingFromCatalog
          ? t("modelsAvailableAfterSave", draft.models.length)
          : enabledCount === draft.models.length
            ? t("enabledCount", draft.models.length)
            : t("enabledOfTotal", enabledCount, draft.models.length);

    const advPreview =
      draft.baseUrl.trim() !== ""
        ? t("displayNameAndBaseUrl", draft.baseUrl.trim())
        : t("displayNameAndBaseUrlTodo");

    return (
      <form noValidate onSubmit={(event) => void handleSaveDraft(scope, event)}>
        <div className="mc-editor-body">
          {options.showHeader !== false && (
            <div className="mc-editor-head">
              <div className="mc-editor-head-left">
                <ModelProviderIcon
                  className="mc-provider-avatar"
                  providerKey={draft.providerKey}
                  displayName={draft.displayName}
                  isCustom={draft.isCustom}
                />
                <h2>
                  <span>{draft.displayName.trim() || t("customApi")}</span>
                  {draft.providerKey !== "" && (
                    <span className="mc-provider-key-label">{draft.providerKey}</span>
                  )}
                </h2>
                {options.firstRun && (
                  <span className="mc-tag mc-tag-brand">{t("recommendedFirst")}</span>
                )}
                {draft.isCustom && <span className="mc-tag mc-tag-muted">{t("custom")}</span>}
              </div>
              {options.backToCatalog ? (
                <button
                  type="button"
                  className="mc-btn mc-btn-xs mc-btn-ghost"
                  onClick={() => setCatalogDraft(undefined)}
                >
                  {t("changeProvider")}
                </button>
              ) : !options.firstRun ? (
                <button
                  type="button"
                  className="mc-icon-btn"
                  aria-label={t("collapseCard")}
                  title={t("collapse")}
                  onClick={() => {
                    setEditingKey(undefined);
                    setEditDraft(undefined);
                  }}
                >
                  <CloseIcon />
                </button>
              ) : null}
            </div>
          )}

          {draft.banner !== undefined && (
            <div
              className={`mc-inline-alert ${draft.banner.kind === "warning" ? "is-warning" : "is-error"}`}
              role="alert"
            >
              <div className="mc-inline-alert-lead">
                <AlertCircleIcon />
                <div>
                  <strong>{draft.banner.title}</strong>
                  <p>{draft.banner.detail}</p>
                </div>
              </div>
              {draft.banner.showReload ? (
                <button
                  type="button"
                  className="mc-btn mc-btn-xs"
                  disabled={refreshing}
                  onClick={() => void handleReloadCard(scope)}
                >
                  {refreshing ? t("refreshing") : t("refreshThisCard")}
                </button>
              ) : (
                <button
                  type="button"
                  className="mc-btn mc-btn-xs"
                  onClick={() =>
                    updateDraftByScope(scope, (current) => ({ ...current, banner: undefined }))
                  }
                >
                  {t("close")}
                </button>
              )}
            </div>
          )}

          {draft.isCustom && (
            <>
              <div className="mc-form-grid-2">
                <div className="mc-field">
                  <label className="mc-field-label" htmlFor={`${scope}-displayName`}>
                    <span>
                      {t("displayNameLabel")}
                      <span className="mc-req">*</span>
                    </span>
                  </label>
                  <input
                    id={`${scope}-displayName`}
                    className={`mc-input${draft.errors.displayName ? " is-invalid" : ""}${draft.focusedField === "displayName" ? " is-focused-error" : ""}`}
                    data-mc-scope={scope}
                    data-mc-field="displayName"
                    maxLength={120}
                    placeholder={t("displayNameExample")}
                    aria-invalid={draft.errors.displayName !== undefined}
                    value={draft.displayName}
                    onChange={(event) => {
                      const value = event.target.value;
                      updateDraftByScope(scope, (current) => {
                        if (current.errors.displayName !== undefined && value.trim() !== "") {
                          const nextErrors: Record<string, string> = { ...current.errors };
                          delete nextErrors.displayName;
                          return { ...current, displayName: value, errors: nextErrors };
                        }
                        return { ...current, displayName: value };
                      });
                    }}
                  />
                  <FieldError message={draft.errors.displayName} />
                </div>

                <div className="mc-field">
                  <label className="mc-field-label" htmlFor={`${scope}-protocol`}>
                    <span>{t("apiProtocol")}</span>
                    <span className="mc-field-label-sub">{t("nativeMultiProtocol")}</span>
                  </label>
                  <select
                    id={`${scope}-protocol`}
                    className="mc-select"
                    value={draft.protocol}
                    onChange={(event) => {
                      const rawProtocol = event.target.value;
                      if (!isModelProviderProtocol(rawProtocol)) return;
                      updateDraftByScope(scope, (current) => ({
                        ...current,
                        protocol: rawProtocol,
                        models: current.models.map((row) =>
                          row.protocol === rawProtocol ? { ...row, protocol: undefined } : row,
                        ),
                      }));
                    }}
                  >
                    {MODEL_PROTOCOL_OPTIONS(t).map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}（{option.endpointHint}）
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mc-field">
                <label className="mc-field-label" htmlFor={`${scope}-baseUrl`}>
                  <span>
                    {t("baseUrlLabel")}
                    <span className="mc-req">*</span>
                  </span>
                </label>
                <input
                  id={`${scope}-baseUrl`}
                  type="url"
                  className={`mc-input mc-mono${draft.errors.baseUrl ? " is-invalid" : ""}${draft.focusedField === "baseUrl" ? " is-focused-error" : ""}`}
                  data-mc-scope={scope}
                  data-mc-field="baseUrl"
                  maxLength={2048}
                  placeholder={modelProtocolOption(draft.protocol, t).baseUrlPlaceholder}
                  aria-invalid={draft.errors.baseUrl !== undefined}
                  value={draft.baseUrl}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateDraftByScope(scope, (current) => {
                      if (
                        current.errors.baseUrl !== undefined &&
                        validateBaseUrlInput(value, t).ok
                      ) {
                        const nextErrors: Record<string, string> = { ...current.errors };
                        delete nextErrors.baseUrl;
                        return { ...current, baseUrl: value, errors: nextErrors };
                      }
                      return { ...current, baseUrl: value };
                    });
                  }}
                />
                {draft.errors.baseUrl ? (
                  <FieldError message={draft.errors.baseUrl} />
                ) : (
                  <p className="mc-field-hint">
                    {modelProtocolOption(draft.protocol, t).baseUrlHint}
                  </p>
                )}
              </div>
            </>
          )}

          {renderApiKeyField(draft, scope)}

          <hr className="mc-card-divider" />

          <div className="mc-section-block">
            <div className="mc-section-bar">
              <button
                type="button"
                className={`mc-section-toggle${draft.modelsOpen ? " is-open" : ""}`}
                aria-expanded={draft.modelsOpen}
                onClick={() =>
                  updateDraftByScope(scope, (current) => ({
                    ...current,
                    modelsOpen: !current.modelsOpen,
                  }))
                }
              >
                <span className="mc-chev">
                  <ChevronRightIcon />
                </span>
                <span>{t("model")}</span>
                <span className="mc-section-toggle-meta">{modelMetaText}</span>
                {modelErr && <span className="mc-error-dot" title={t("modelsSectionErrors")} />}
              </button>
              <div className="mc-section-actions">
                <button
                  type="button"
                  className="mc-btn mc-btn-sm"
                  disabled={discoverBusy || catalogBusy || isSaving}
                  onClick={(event) => void handleDiscoverModels(scope, event.currentTarget)}
                >
                  {discoverBusy ? <LoaderIcon /> : <DownloadIcon />}
                  <span>
                    {discoverBusy ? modelDiscoveryCopy(t).loading : modelDiscoveryCopy(t).fetch}
                  </span>
                </button>
                {hasUnaddedCatalogModels && (
                  <button
                    type="button"
                    className="mc-btn mc-btn-sm"
                    disabled={catalogBusy || discoverBusy || isSaving}
                    onClick={() => void handleOpenCatalogPicker(scope)}
                  >
                    {catalogBusy ? <LoaderIcon /> : <SearchIcon />}
                    <span>
                      {isLargeCatalog
                        ? t("selectFromCatalog", catMeta.modelCount)
                        : t("addFromCatalog")}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {draft.discoverError !== undefined && (
              <div className="mc-inline-alert is-error" role="alert">
                <div className="mc-inline-alert-lead">
                  <AlertCircleIcon />
                  <div>
                    <strong>{draft.discoverError.title}</strong>
                    <p>{draft.discoverError.detail}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="mc-btn mc-btn-xs"
                  onClick={() =>
                    updateDraftByScope(scope, (current) => ({
                      ...current,
                      discoverError: undefined,
                    }))
                  }
                >
                  {t("close")}
                </button>
              </div>
            )}

            {draft.modelsOpen && (
              <>
                {draft.models.length === 0 ? (
                  <div
                    className={`mc-models-empty-box${draft.errors.models ? " is-invalid" : ""}`}
                    role={draft.errors.models ? "alert" : undefined}
                  >
                    {draft.errors.models ??
                      (catalogBusy ? t("loadingBuiltinCatalog") : modelDiscoveryCopy(t).emptyDraft)}
                  </div>
                ) : (
                  <>
                    <div className="mc-model-rows">
                      {draft.models.map((model, index) =>
                        renderModelRow(draft, model, index, scope),
                      )}
                    </div>
                    <FieldError message={draft.errors.models} />
                  </>
                )}
                <div className="mc-add-row-toolbar">
                  <button
                    type="button"
                    className="mc-btn mc-btn-sm"
                    disabled={draft.models.length >= MAX_PROVIDER_MODELS || isSaving}
                    onClick={() => {
                      const row = blankManualModelRow();
                      updateDraftByScope(scope, (current) => {
                        const nextErrors = { ...current.errors };
                        delete nextErrors.models;
                        return {
                          ...current,
                          models: [...current.models, row],
                          modelsOpen: true,
                          expandedRows: { ...current.expandedRows, [row.uid]: true },
                          errors: nextErrors,
                        };
                      });
                      setPendingFocus({ scope, field: `model:${row.uid}:id` });
                    }}
                  >
                    <PlusIcon />
                    <span>{draft.isCustom ? t("addModelManually") : t("addModel")}</span>
                  </button>
                  {draft.isCustom && (
                    <span className="mc-field-hint">{t("manualAddDefaultsNote")}</span>
                  )}
                </div>
              </>
            )}
          </div>

          {!draft.isCustom && (
            <>
              <hr className="mc-card-divider" />
              <div className="mc-section-block">
                <div className="mc-section-bar">
                  <button
                    type="button"
                    className={`mc-section-toggle${draft.advancedOpen ? " is-open" : ""}`}
                    aria-expanded={draft.advancedOpen}
                    onClick={() =>
                      updateDraftByScope(scope, (current) => ({
                        ...current,
                        advancedOpen: !current.advancedOpen,
                      }))
                    }
                  >
                    <span className="mc-chev">
                      <ChevronRightIcon />
                    </span>
                    <span>{t("advancedSettings")}</span>
                    {!draft.advancedOpen && (
                      <span className="mc-section-toggle-meta">{advPreview}</span>
                    )}
                    {advErr && (
                      <span className="mc-error-dot" title={t("advancedSettingsErrors")} />
                    )}
                  </button>
                </div>

                {draft.advancedOpen && (
                  <div className={`mc-advanced-panel${advErr ? " has-error" : ""}`}>
                    <div className="mc-form-grid-2">
                      <div className="mc-field">
                        <label className="mc-field-label" htmlFor={`${scope}-displayName`}>
                          <span>
                            {t("displayNameLabel")}
                            <span className="mc-req">*</span>
                          </span>
                        </label>
                        <input
                          id={`${scope}-displayName`}
                          className={`mc-input mc-input-sm${draft.errors.displayName ? " is-invalid" : ""}${draft.focusedField === "displayName" ? " is-focused-error" : ""}`}
                          data-mc-scope={scope}
                          data-mc-field="displayName"
                          maxLength={120}
                          aria-invalid={draft.errors.displayName !== undefined}
                          value={draft.displayName}
                          onChange={(event) => {
                            const value = event.target.value;
                            updateDraftByScope(scope, (current) => {
                              if (current.errors.displayName !== undefined && value.trim() !== "") {
                                const nextErrors: Record<string, string> = { ...current.errors };
                                delete nextErrors.displayName;
                                return { ...current, displayName: value, errors: nextErrors };
                              }
                              return { ...current, displayName: value };
                            });
                          }}
                        />
                        <FieldError message={draft.errors.displayName} />
                      </div>
                      <div className="mc-field">
                        <label className="mc-field-label" htmlFor={`${scope}-providerKey`}>
                          <span>{t("providerId")}</span>
                          <span className="mc-field-label-sub">{t("readOnly")}</span>
                        </label>
                        <input
                          id={`${scope}-providerKey`}
                          className="mc-input mc-input-sm mc-mono"
                          readOnly
                          value={draft.providerKey}
                        />
                      </div>
                    </div>

                    <div className="mc-field">
                      <label className="mc-field-label" htmlFor={`${scope}-baseUrl`}>
                        <span>
                          {t("baseUrlLabel")}
                          <span className="mc-req">*</span>
                        </span>
                      </label>
                      <input
                        id={`${scope}-baseUrl`}
                        type="url"
                        className={`mc-input mc-input-sm mc-mono${draft.errors.baseUrl ? " is-invalid" : ""}${draft.focusedField === "baseUrl" ? " is-focused-error" : ""}`}
                        data-mc-scope={scope}
                        data-mc-field="baseUrl"
                        maxLength={2048}
                        placeholder={
                          draft.templateBaseUrlPlaceholder ?? "https://api.example.com/v1"
                        }
                        aria-invalid={draft.errors.baseUrl !== undefined}
                        value={draft.baseUrl}
                        onChange={(event) => {
                          const value = event.target.value;
                          updateDraftByScope(scope, (current) => {
                            if (
                              current.errors.baseUrl !== undefined &&
                              validateBaseUrlInput(value, t).ok
                            ) {
                              const nextErrors: Record<string, string> = { ...current.errors };
                              delete nextErrors.baseUrl;
                              return { ...current, baseUrl: value, errors: nextErrors };
                            }
                            return { ...current, baseUrl: value };
                          });
                        }}
                      />
                      {draft.errors.baseUrl ? (
                        <FieldError message={draft.errors.baseUrl} />
                      ) : (
                        <p className="mc-field-hint">
                          {draft.templateBaseUrlHint ?? t("baseUrlOverrideHint")}
                        </p>
                      )}
                    </div>

                    <div className="mc-field">
                      <div className="mc-field-label">
                        <span>{t("apiProtocol")}</span>
                        <span className="mc-field-label-sub">
                          {(catMeta?.protocols.length ?? 0) > 1
                            ? t("mixedProtocolCatalog")
                            : t("fromCatalogAuto")}
                        </span>
                      </div>
                      <div className="mc-protocol-pill">
                        <span>{modelProtocolOption(draft.protocol, t).label}</span>
                        <span className="mc-mono">
                          {modelProtocolOption(draft.protocol, t).endpointHint}
                        </span>
                      </div>
                      {catMeta !== undefined && catMeta.protocols.length > 1 && (
                        <p className="mc-field-hint">
                          {t("catalogProtocolsColon")}
                          {catMeta.protocols
                            .map((protocol) => modelProtocolOption(protocol, t).label)
                            .join("、")}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="mc-editor-foot admin-sticky-actions">
          <div className="mc-editor-foot-left">
            {testNeedsSave ? (
              <span id={`${scope}-test-hint`}>{t("testNeedsSave")}</span>
            ) : !draft.isNew ? (
              <span>
                {isEditingActiveProvider
                  ? t("saveAppliesUpdatesDefault")
                  : t("saveAppliesKeepsDefault")}
              </span>
            ) : options.firstRun || providers.length === 0 ? (
              <span>{t("saveAppliesSetsDefault", firstEnabledLabel)}</span>
            ) : (
              <label className="mc-check-label is-compact">
                <input
                  type="checkbox"
                  checked={draft.setAsDefault}
                  onChange={(event) =>
                    updateDraftByScope(scope, (current) => ({
                      ...current,
                      setAsDefault: event.target.checked,
                    }))
                  }
                />
                <span>{t("saveSetsFirstAsDefault")}</span>
              </label>
            )}
          </div>
          <div className="mc-editor-foot-right">
            {!draft.isNew && options.savedRevision !== undefined && (
              <button
                type="button"
                className="mc-btn mc-btn-sm"
                disabled={isTesting || isSaving || testNeedsSave}
                aria-describedby={testNeedsSave ? `${scope}-test-hint` : undefined}
                onClick={() => {
                  if (options.savedRevision !== undefined) {
                    void handleTestProvider(options.savedRevision);
                  }
                }}
              >
                {isTesting && <LoaderIcon />}
                <span>{isTesting ? t("testing") : t("testConnection")}</span>
              </button>
            )}
            {!options.firstRun && (
              <button
                type="button"
                className="mc-btn mc-btn-sm"
                disabled={isSaving}
                onClick={() => {
                  if (scope === "edit") {
                    setEditingKey(undefined);
                    setEditDraft(undefined);
                  } else {
                    handleCancelAdd();
                  }
                }}
              >
                {t("cancel")}
              </button>
            )}
            <button
              type="submit"
              className="mc-btn mc-btn-sm mc-btn-primary"
              disabled={
                isSaving || overview === undefined || (catalogBusy && draft.models.length === 0)
              }
            >
              {isSaving ? t("saving") : t("save")}
            </button>
          </div>
        </div>
      </form>
    );
  };

  const renderCollapsedProvider = (revision: ModelProviderRevisionDto) => {
    const config = revision.configuration;
    const providerKey = config.providerKey;
    const sensitive = isSecretLikeProviderKey(providerKey);
    const isCustom = !catalogById.has(providerKey);
    const isDefaultProvider = activeModel?.configuration.providerKey === providerKey;
    const enabledCount = config.models.filter((item) => item.enabled).length;
    const isTesting = testingKeys.has(providerKey);
    const localSuccess = localProbeSuccesses[providerKey];
    const hasFreshLocalSuccess =
      localSuccess !== undefined &&
      localSuccess.revision === revision.revision &&
      revision.probeStatus !== "failed";
    const localFailure = localProbeFailures[providerKey];
    const hasFreshLocalFailure =
      localFailure !== undefined &&
      localFailure.revision === revision.revision &&
      revision.probeStatus !== "healthy";
    const effectiveProbeStatus = hasFreshLocalFailure
      ? "failed"
      : hasFreshLocalSuccess
        ? "healthy"
        : revision.probeStatus;
    const failedDetail = hasFreshLocalFailure
      ? stripDefaultModelPrefix(localFailure.detail, "test")
      : undefined;
    const isFailed = !isTesting && effectiveProbeStatus === "failed";

    const probeNode = isTesting ? (
      <span className="mc-probe-inline is-testing">
        <LoaderIcon />
        <span>{t("testingConnection")}</span>
      </span>
    ) : effectiveProbeStatus === "healthy" ? (
      <span className="mc-probe-inline is-healthy mc-tnum">
        <CheckIcon />
        <span>{hasFreshLocalSuccess ? localSuccess.detail : t("connectionVerified")}</span>
      </span>
    ) : effectiveProbeStatus === "failed" ? (
      <span className="mc-probe-inline is-failed" role={failedDetail ? undefined : "alert"}>
        <AlertCircleIcon />
        <span>{failedDetail ? t("testNotPassed") : t("lastTestNotPassed")}</span>
      </span>
    ) : (
      <span className="mc-probe-inline is-untested">{t("notTested")}</span>
    );

    const modelCountLabel =
      enabledCount === config.models.length
        ? t("modelCount", enabledCount)
        : t("enabledOfTotalShort", enabledCount, config.models.length);

    return (
      <article key={providerKey} className="mc-provider-card is-collapsed">
        <div className="mc-provider-summary">
          <button
            type="button"
            className={`mc-provider-summary-main${sensitive ? " is-disabled" : ""}`}
            disabled={sensitive}
            aria-label={t("editItem", config.displayName)}
            onClick={() => handleOpenEdit(revision)}
          >
            <ModelProviderIcon
              className="mc-provider-avatar"
              providerKey={providerKey}
              displayName={config.displayName}
              isCustom={isCustom}
            />
            <span className="mc-provider-identity">
              <span className="mc-provider-title-row">
                <strong>{config.displayName}</strong>
                {isCustom && <span className="mc-tag mc-tag-muted">{t("custom")}</span>}
                {isDefaultProvider && (
                  <span className="mc-tag mc-tag-brand">{t("includesDefaultModel")}</span>
                )}
                {sensitive && (
                  <span className="mc-tag mc-tag-warning">{t("suspectedKeyQuarantined")}</span>
                )}
              </span>
              <span className="mc-provider-subline">
                <span className="mc-mono">{hostnameOf(config.baseUrl, t)}</span>
                <span className="mc-sep">·</span>
                <span className="mc-tnum mc-key-summary">
                  <span
                    className={`mc-status-dot${isFailed ? " is-error" : config.credentialConfigured ? "" : " is-muted"}`}
                  />
                  {config.credentialConfigured ? t("keyConfigured") : t("keyNotConfigured")} ·{" "}
                  {modelCountLabel}
                </span>
              </span>
              {isFailed && failedDetail && (
                <span className="mc-provider-probe-row" role="alert">
                  {failedDetail}
                </span>
              )}
            </span>
          </button>
          <div className="mc-provider-summary-actions">
            {probeNode}
            <button
              type="button"
              className="mc-btn mc-btn-sm"
              disabled={isTesting || sensitive}
              onClick={() => void handleTestProvider(revision)}
            >
              {isTesting ? t("testing") : isFailed ? t("retest") : t("testConnection")}
            </button>
            <button
              type="button"
              className="mc-btn mc-btn-sm"
              disabled={sensitive}
              onClick={() => handleOpenEdit(revision)}
            >
              {t("edit")}
            </button>
          </div>
        </div>
        {isDefaultProvider && !sensitive && (
          <div className="mc-current-config">
            <div className="mc-current-field">
              <strong>API Key</strong>
              <span>
                {config.credentialConfigured ? t("apiKeyConfiguredHidden") : t("notConfigured")}
              </span>
            </div>
            <div className="mc-current-field">
              <strong>{t("modelList")}</strong>
              <span>{modelCountLabel}</span>
            </div>
            <ul className="mc-current-models">
              {config.models.map((model) => (
                <li key={model.id}>
                  <code>{model.id}</code>
                  <span>{model.enabled ? t("enabled") : t("disabled")}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </article>
    );
  };

  const filteredCatalogProviders = useMemo(() => {
    const query = catalogSearch.trim().toLocaleLowerCase("en-US");
    if (query === "") return sortedCatalogProviders;
    return sortedCatalogProviders.filter(
      (provider) =>
        provider.displayName.toLocaleLowerCase("en-US").includes(query) ||
        provider.providerId.toLocaleLowerCase("en-US").includes(query),
    );
  }, [catalogSearch, sortedCatalogProviders]);

  const renderAddCard = () => (
    <article
      className={`mc-provider-card is-expanded${
        (addTab === "catalog" && catalogDraft && Object.keys(catalogDraft.errors).length > 0) ||
        (addTab === "custom" && Object.keys(customDraft.errors).length > 0)
          ? " has-card-error"
          : ""
      }`}
    >
      <div
        className={`mc-editor-body${addTab === "catalog" && catalogDraft === undefined ? "" : " is-tab-header-only"}`}
      >
        <div className="mc-editor-head">
          <div className="mc-segmented" role="tablist" aria-label={t("addMethod")}>
            <button
              type="button"
              role="tab"
              aria-selected={addTab === "catalog"}
              className={`mc-segmented-btn${addTab === "catalog" ? " is-active" : ""}`}
              disabled={discoverBusy || savingScope !== undefined}
              onClick={() => setAddTab("catalog")}
            >
              {t("builtinProviderCatalog")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={addTab === "custom"}
              className={`mc-segmented-btn${addTab === "custom" ? " is-active" : ""}`}
              disabled={discoverBusy || savingScope !== undefined}
              onClick={() => setAddTab("custom")}
            >
              {t("customModelApi")}
            </button>
          </div>
          <button
            type="button"
            className="mc-icon-btn"
            aria-label={t("closeAddCard")}
            title={t("cancel")}
            onClick={handleCancelAdd}
          >
            <CloseIcon />
          </button>
        </div>
        <p className="mc-field-hint mc-tab-desc">
          {addTab === "catalog" ? t("catalogModeHint") : t("customModeHint")}
        </p>

        {addTab === "catalog" && catalogDraft === undefined && (
          <>
            <div className="mc-search-input-wrap">
              <SearchIcon />
              <input
                type="search"
                className="mc-input mc-input-sm"
                aria-label={t("searchBuiltinProviders")}
                placeholder={t("searchBuiltinProvidersPlaceholder", sortedCatalogProviders.length)}
                value={catalogSearch}
                onChange={(event) => setCatalogSearch(event.target.value)}
              />
            </div>
            <div className="mc-catalog-grid">
              {filteredCatalogProviders.length === 0 ? (
                <div className="mc-models-empty-box mc-grid-full">{t("noMatchingProviders")}</div>
              ) : (
                filteredCatalogProviders.map((provider) => {
                  const alreadyAdded = existingProviderKeys.has(provider.providerId);
                  const needsUrl = hasTemplatePlaceholder(provider.baseUrl);
                  const isLarge = provider.modelCount > LARGE_CATALOG_THRESHOLD;
                  const isMixedProtocol = provider.protocols.length > 1;
                  return (
                    <button
                      key={provider.providerId}
                      type="button"
                      className="mc-catalog-item"
                      disabled={alreadyAdded || catalogBusy}
                      onClick={() => void handlePickCatalogProvider(provider)}
                    >
                      <ModelProviderIcon
                        className="mc-catalog-item-mark"
                        providerKey={provider.providerId}
                        displayName={provider.displayName}
                      />
                      <span className="mc-catalog-item-copy">
                        <strong>{provider.displayName}</strong>
                        <small className="mc-tnum">
                          {t("modelCount", provider.modelCount)}
                          {needsUrl ? t("needsUrlSuffix") : ""}
                          {isMixedProtocol ? t("mixedProtocolSuffix") : ""}
                          {isLarge ? t("selectAsNeededSuffix") : ""}
                        </small>
                      </span>
                      {alreadyAdded && <span className="mc-tag mc-tag-muted">{t("added")}</span>}
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {addTab === "catalog" &&
        catalogDraft !== undefined &&
        renderEditorForm(catalogDraft, "add-catalog", {
          showHeader: true,
          backToCatalog: true,
        })}
      {addTab === "custom" &&
        renderEditorForm(customDraft, "add-custom", {
          showHeader: false,
        })}
    </article>
  );

  const renderModal = () => {
    if (modal === undefined) return null;

    const query = modal.search.trim().toLocaleLowerCase("en-US");
    const visibleItems = modal.items.filter(
      (item) =>
        query === "" ||
        item.id.toLocaleLowerCase("en-US").includes(query) ||
        item.name.toLocaleLowerCase("en-US").includes(query),
    );
    const isDiscover = modal.kind === "discover";
    const draftRows = getDraftByScope(modal.scope)?.models ?? [];
    const addedIds = new Set(isDiscover ? draftRows.map((row) => row.id.trim()) : []);
    const checkedCount = modal.items.filter(
      (item) => item.checked && !addedIds.has(item.id),
    ).length;
    const availableSlots = Math.max(0, MAX_PROVIDER_MODELS - draftRows.length);
    const renderedItems = isDiscover ? visibleItems.slice(0, pickerVisibleCount) : visibleItems;

    return (
      <div
        className="mc-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mc-modal-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setModal(undefined);
            setPickerNotice(undefined);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setModal(undefined);
            setPickerNotice(undefined);
          }
        }}
      >
        <div className="mc-modal-panel">
          <div className="mc-modal-head">
            <div>
              <h3 className="admin-section-title" id="mc-modal-title">
                {isDiscover
                  ? modelDiscoveryCopy(t).pickerTitle(modal.items.length)
                  : t("selectFromCatalogTitle", modal.displayName, modal.totalCount)}
              </h3>
              {!isDiscover && <p className="mc-modal-subtitle">{t("selectModelsHint")}</p>}
            </div>
            <button
              type="button"
              className="mc-icon-btn"
              aria-label={t("close")}
              onClick={() => {
                setModal(undefined);
                setPickerNotice(undefined);
              }}
            >
              <CloseIcon />
            </button>
          </div>
          <div className="mc-modal-body">
            <div className="mc-search-input-wrap">
              <SearchIcon />
              <input
                type="search"
                ref={pickerSearchRef}
                className="mc-input mc-input-sm"
                aria-label={t("searchModelIdOrName")}
                placeholder={t("searchModelIdOrNamePlaceholder")}
                value={modal.search}
                onChange={(event) => {
                  const value = event.target.value;
                  setPickerVisibleCount(PICKER_PAGE_SIZE);
                  if (pickerListRef.current !== null) pickerListRef.current.scrollTop = 0;
                  setModal((current) =>
                    current === undefined ? current : { ...current, search: value },
                  );
                }}
              />
            </div>
            <div className="mc-picker-toolbar">
              <div className="mc-picker-toolbar-actions">
                <button
                  type="button"
                  className="mc-text-link-btn"
                  onClick={() => {
                    const modalIds = new Set(modal.items.map((item) => item.id));
                    const manualCount = isDiscover
                      ? draftRows.length
                      : draftRows.filter(
                          (row) => row.id.trim() !== "" && !modalIds.has(row.id.trim()),
                        ).length;
                    const maxSelectable = Math.max(0, MAX_PROVIDER_MODELS - manualCount);
                    const visibleIds = new Set(visibleItems.map((item) => item.id));
                    let selected = checkedCount;
                    let truncated = false;
                    const nextItems = modal.items.map((item) => {
                      if (!visibleIds.has(item.id) || addedIds.has(item.id) || item.checked) {
                        return item;
                      }
                      if (selected < maxSelectable) {
                        selected += 1;
                        return { ...item, checked: true };
                      }
                      truncated = true;
                      return item;
                    });
                    setModal((current) =>
                      current === undefined ? current : { ...current, items: nextItems },
                    );
                    setPickerNotice(
                      truncated
                        ? modelDiscoveryCopy(t).limit(MAX_PROVIDER_MODELS, maxSelectable)
                        : undefined,
                    );
                  }}
                >
                  {t("selectAllShown")}
                </button>
                <button
                  type="button"
                  className="mc-text-link-btn"
                  onClick={() => {
                    const visibleIds = new Set(visibleItems.map((item) => item.id));
                    setModal((current) =>
                      current === undefined
                        ? current
                        : {
                            ...current,
                            items: current.items.map((item) =>
                              visibleIds.has(item.id) ? { ...item, checked: false } : item,
                            ),
                          },
                    );
                    setPickerNotice(undefined);
                  }}
                >
                  {t("clearSelection")}
                </button>
              </div>
              <span className="mc-tnum" aria-live="polite">
                {t("selectedPrefix")}
                <strong>{locale === "zh-CN" ? checkedCount : t("modelCount", checkedCount)}</strong>
                {locale === "zh-CN" && t("selectedSuffix")}
                {isDiscover
                  ? query !== "" && ` · ${modelDiscoveryCopy(t).matchCount(visibleItems.length)}`
                  : t("currentlyShowingItems", visibleItems.length)}
              </span>
            </div>
            {pickerNotice !== undefined && (
              <p className="mc-field-hint is-warning" role="status">
                {pickerNotice}
              </p>
            )}
            <div className="mc-picker-list" ref={pickerListRef}>
              {visibleItems.length === 0 ? (
                <div className="mc-picker-empty">{t("noMatchingModels")}</div>
              ) : (
                renderedItems.map((item) => {
                  const alreadyAdded = addedIds.has(item.id);
                  const capacityLabel =
                    item.contextWindow !== undefined && item.maxTokens !== undefined
                      ? `${formatTokenCompact(item.contextWindow)} / ${formatTokenCompact(item.maxTokens)}`
                      : item.contextWindow !== undefined
                        ? t("contextDefaultOutput16k", formatTokenCompact(item.contextWindow))
                        : item.maxTokens !== undefined
                          ? t("contextDefault128kOutput", formatTokenCompact(item.maxTokens))
                          : t("notReturnedDefaults");
                  const priceLabel =
                    item.pricing?.inputPerMillion !== undefined
                      ? `${formatPriceCompact(item.pricing.inputPerMillion, item.pricing.currency)} / M`
                      : undefined;
                  return (
                    <label
                      key={item.id}
                      className={`mc-picker-row${item.checked ? " is-checked" : ""}${alreadyAdded ? " is-added" : ""}`}
                    >
                      <span className="mc-picker-row-left">
                        <input
                          type="checkbox"
                          checked={alreadyAdded || item.checked}
                          disabled={alreadyAdded}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            if (isDiscover && checked && checkedCount >= availableSlots) {
                              setPickerNotice(
                                modelDiscoveryCopy(t).limit(MAX_PROVIDER_MODELS, availableSlots),
                              );
                              return;
                            }
                            setModal((current) =>
                              current === undefined
                                ? current
                                : {
                                    ...current,
                                    items: current.items.map((candidate) =>
                                      candidate.id === item.id
                                        ? { ...candidate, checked }
                                        : candidate,
                                    ),
                                  },
                            );
                            setPickerNotice(undefined);
                          }}
                        />
                        <span className="mc-picker-row-copy">
                          <code title={item.id}>{item.id}</code>
                          {item.name !== "" && item.name !== item.id && (
                            <small title={item.name}>{item.name}</small>
                          )}
                          {item.protocol !== undefined && (
                            <span className="mc-tag mc-tag-muted mc-picker-row-protocol">
                              {modelProtocolOption(item.protocol, t).shortLabel}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="mc-picker-row-meta">
                        {alreadyAdded ? (
                          <span className="mc-tag mc-tag-muted">{modelDiscoveryCopy(t).added}</span>
                        ) : (
                          <div>{capacityLabel}</div>
                        )}
                        {!alreadyAdded && priceLabel !== undefined && (
                          <div className="mc-picker-row-price">{priceLabel}</div>
                        )}
                      </span>
                    </label>
                  );
                })
              )}
              {renderedItems.length < visibleItems.length && (
                <button
                  type="button"
                  className="mc-picker-more mc-text-link-btn"
                  onClick={() => setPickerVisibleCount((count) => count + PICKER_PAGE_SIZE)}
                >
                  {modelDiscoveryCopy(t).showMore}
                </button>
              )}
            </div>
          </div>
          <div className="mc-modal-foot">
            <span className="mc-field-hint">
              {isDiscover ? modelDiscoveryCopy(t).capacityDefault : t("catalogCapabilitiesApplied")}
            </span>
            <div className="mc-modal-foot-actions">
              <button
                type="button"
                className="mc-btn mc-btn-sm"
                onClick={() => {
                  setModal(undefined);
                  setPickerNotice(undefined);
                }}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                className="mc-btn mc-btn-sm mc-btn-primary"
                disabled={checkedCount === 0}
                onClick={handleApplyPicker}
              >
                {isDiscover
                  ? modelDiscoveryCopy(t).add(checkedCount)
                  : t("updateListN", checkedCount)}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderProvider = (revision: ModelProviderRevisionDto) => {
    if (editingKey === revision.configuration.providerKey && editDraft !== undefined) {
      return (
        <article
          key={revision.configuration.providerKey}
          className={`mc-provider-card is-expanded${Object.keys(editDraft.errors).length > 0 ? " has-card-error" : ""}`}
        >
          {renderEditorForm(editDraft, "edit", { savedRevision: revision })}
        </article>
      );
    }
    return renderCollapsedProvider(revision);
  };
  const defaultProvider = providers.find(
    (item) => item.configuration.providerKey === activeModel?.configuration.providerKey,
  );
  const otherProviders = providers.filter((item) => item !== defaultProvider);
  return (
    <div className="models-stage" ref={stageRef}>
      <header className="mc-page-head">
        <div>
          <h1>{t("navModels")}</h1>
          <p>{isEmpty ? t("enterProviderKeyNewTasks") : t("enterProviderKeyAllEnabled")}</p>
        </div>
        <div className="admin-head-actions">
          <button
            type="button"
            className="mc-btn mc-btn-sm"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            {refreshing ? <LoaderIcon /> : <RefreshIcon />}
            <span>{t("refresh")}</span>
          </button>
          {!adding && (
            <button
              type="button"
              className={editingKey || isEmpty ? "mc-btn" : "mc-btn mc-btn-primary"}
              onClick={handleStartAdd}
            >
              <PlusIcon />
              <span>{t("addModelProvider")}</span>
            </button>
          )}
        </div>
      </header>

      {controlUnavailable ? (
        <section
          className="mc-inline-alert is-warning"
          role="alert"
          aria-label={t("currentModelStatus")}
        >
          <div className="mc-inline-alert-lead">
            <AlertCircleIcon />
            <div>
              <strong>{t("cannotConfirmActiveModel")}</strong>
              <p>{t("controlServiceDown")}</p>
            </div>
          </div>
          <button type="button" className="mc-btn mc-btn-xs" onClick={() => void handleRefresh()}>
            {t("retry")}
          </button>
        </section>
      ) : !revisionsLoaded ? (
        <section className="mc-default-model-bar is-empty" aria-label={t("currentModelStatus")}>
          <LoaderIcon />
          <span>{t("loadingModelSettings")}</span>
        </section>
      ) : providers.length === 0 ? (
        <section className="mc-default-model-bar is-empty" aria-label={t("currentModelStatus")}>
          <InfoIcon />
          <span>
            {t("noProviderConfiguredPrefix")}
            <code>MODEL_*</code>
            {t("noProviderConfiguredSuffix", " ")}
          </span>
        </section>
      ) : (
        <section className="mc-default-model-bar" aria-label={t("platformDefaultModel")}>
          <div className="mc-default-model-meta">
            <strong>
              <span>{t("platformDefaultModel")}</span>
              <span className="mc-tag mc-tag-muted">{t("appliesImmediately")}</span>
            </strong>
            <small className="mc-tnum">
              {t(
                "defaultModelSummary",
                providers.length,
                locale === "zh-CN"
                  ? totalEnabledModels
                  : t("enabledModelCount", totalEnabledModels),
              )}
            </small>
          </div>
          <div className="mc-default-model-control">
            <Select<string>
              aria-label={t("selectPlatformDefaultModel")}
              disabled={switchingDefault || overview === undefined || enabledGroups.length === 0}
              value={activeDefaultOptionValue || null}
              placeholder={
                enabledGroups.length === 0
                  ? t("enableAtLeastOneModel")
                  : t("selectDefaultModelDeployment")
              }
              showSearch={{ optionFilterProp: "title" }}
              onChange={(value) => void handleSwitchPlatformDefault(value)}
              options={[
                ...(activeModel !== undefined && !activeDefaultStillInLatest
                  ? [
                      defaultModelOption(
                        activeModel.configuration,
                        activeModel.configuration.defaultModelId,
                        t("currentDefaultSuffix", activeModel.configuration.defaultModelId),
                      ),
                    ]
                  : []),
                ...enabledGroups.map(({ revision: { configuration }, models }) => ({
                  key: configuration.providerKey,
                  label: configuration.displayName,
                  options: models.map((model) =>
                    defaultModelOption(configuration, model.id, model.name || model.id),
                  ),
                })),
              ]}
            />
          </div>
        </section>
      )}

      {queryError !== undefined && !controlUnavailable && (
        <div className="mc-inline-alert is-error" role="alert">
          <div className="mc-inline-alert-lead">
            <AlertCircleIcon />
            <div>
              <strong>{t("settingsLoadError")}</strong>
              <p>{queryError}</p>
            </div>
          </div>
          <button type="button" className="mc-btn mc-btn-xs" onClick={onDismissQueryError}>
            {t("close")}
          </button>
        </div>
      )}

      {topBanner !== undefined && (
        <div className="mc-inline-alert is-error" role="alert">
          <div className="mc-inline-alert-lead">
            <AlertCircleIcon />
            <div>
              <strong>{topBanner.title}</strong>
              <p>{topBanner.detail}</p>
            </div>
          </div>
          <button
            type="button"
            className="mc-btn mc-btn-xs"
            onClick={() => setTopBanner(undefined)}
          >
            {t("close")}
          </button>
        </div>
      )}

      <div className="mc-provider-stack">
        {isEmpty && !firstRunDismissed && !adding && firstRunDraft !== undefined ? (
          <article
            className={`mc-provider-card is-expanded${Object.keys(firstRunDraft.errors).length > 0 ? " has-card-error" : ""}`}
          >
            {renderEditorForm(firstRunDraft, "edit", { firstRun: true })}
          </article>
        ) : (
          <>
            {defaultProvider && renderProvider(defaultProvider)}
            {otherProviders.length > 0 && (
              <section className="mc-other-providers" aria-label={t("otherProviders")}>
                {otherProviders.map(renderProvider)}
              </section>
            )}
          </>
        )}

        {adding && renderAddCard()}
      </div>

      {renderModal()}

      {toast !== undefined && (
        <div className="mc-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
