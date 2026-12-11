import {
  createTranslator,
  type MessageArgument,
  type UiLocale,
  useUiLocale,
} from "@hoox/ui-theme/locale";
import { en } from "./en.js";
import { type AdminMessageKey, legacy } from "./message.js";

export { type AdminMessageKey, legacy } from "./message.js";

export type AdminTranslate = (key: AdminMessageKey, ...args: MessageArgument[]) => string;

export const zh: AdminTranslate = legacy;
const english = createTranslator<AdminMessageKey>(en, "en");

export const localeOf = (translate: AdminTranslate): UiLocale =>
  translate === zh ? "zh-CN" : "en";

export function useAdminCopy() {
  const { locale } = useUiLocale();
  return { locale, t: locale === "zh-CN" ? zh : english };
}
