import { type AdminTranslate, zh } from "./i18n/copy.js";
export const modelDiscoveryCopy = (t: AdminTranslate = zh) => ({
  fetch: t("discoverModels"),
  loading: t("discovering"),
  keyRequired: t("enterKeyToDiscover"),
  addressChanged: t("baseUrlChangedReenterKey"),
  unavailable: t("discoveryNotSupported"),
  failed: (reason: string) => t("discoveryError", reason),
  empty: t("discoveryEmpty"),
  manualFallback: t("canAddManually"),
  emptyDraft: t("discoverOrAddManually"),
  pickerTitle: (count: number) => t("selectModelsCount", count),
  added: t("added"),
  add: (count: number) => t("addToList", count),
  addedToDraft: (count: number) => t("addedModelsSaveToApply", count),
  showMore: t("showMore"),
  matchCount: (count: number) => t("matchesCount", count),
  limit: (maximum: number, slots: number) => t("providerModelLimit", maximum, slots),
});
