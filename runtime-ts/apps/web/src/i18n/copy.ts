import { createTranslator, type MessageArgument, useUiLocale } from "@hoox/ui-theme/locale";
import { en } from "./en.js";
import { zhCN } from "./zh-CN.js";

import type { Message, MessageKey } from "./message.js";
export { type Message, type MessageKey, message, LocalError } from "./message.js";

export const zh = createTranslator(zhCN, "zh-CN");
const english = createTranslator<MessageKey>(en, "en");

export type Translate = (key: MessageKey, ...args: MessageArgument[]) => string;

function readMessage(t: Translate, value: Message | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (t === zh && value.chinese !== undefined) return value.chinese;
  return t(value.key, ...(value.args ?? []));
}

const copy = {
  "zh-CN": { t: zh, text: (value: Message | undefined) => readMessage(zh, value) },
  en: { t: english, text: (value: Message | undefined) => readMessage(english, value) },
};

export function useWorkspaceCopy() {
  const { locale } = useUiLocale();
  return { ...copy[locale], locale };
}
