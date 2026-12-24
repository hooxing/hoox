import { AsyncLocalStorage } from "node:async_hooks";
import { en } from "./en.js";
import { type Messages, zh } from "./zh.js";

export type Locale = "zh" | "en";

const catalogs: Readonly<Record<Locale, Messages>> = { zh, en };
const active = new AsyncLocalStorage<Locale>();

/**
 * HOOX_LANG 优先，其次按 POSIX 顺序取 LC_ALL、LC_MESSAGES、LANG。
 * 都没设时（常见于 Windows）取运行时的系统区域，避免中文系统突然变成英文。
 */
export function resolveLocale(
  env: Readonly<Record<string, string | undefined>>,
  systemLocale: () => string = () => Intl.DateTimeFormat().resolvedOptions().locale,
): Locale {
  const value = env.HOOX_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || systemLocale();
  return /^zh(?![a-z])/iu.test(value) ? "zh" : "en";
}

export function withLocale<Result>(locale: Locale, run: () => Result): Result {
  return active.run(locale, run);
}

/** 当前调用的文案；不在 withLocale 内时用中文。 */
export function messages(): Messages {
  return catalogs[active.getStore() ?? "zh"];
}
