import { localeNames } from "./locale-copy.js";
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";

export type UiLocale = "zh-CN" | "en";

type LocaleState = {
  readonly locale: UiLocale;
  readonly setLocale: (locale: UiLocale) => void;
};

const storageKey = "hoox.ui-locale";
const LocaleContext = createContext<LocaleState>({ locale: "zh-CN", setLocale: () => {} });

function readLocale(): UiLocale {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // 存储不可用时仍可在当前页面切换语言。
  }
  return /^zh(?:-|$)/iu.test(navigator.language) ? "zh-CN" : "en";
}

export function UiLocaleProvider({
  children,
  initialLocale,
}: {
  readonly children: ReactNode;
  readonly initialLocale?: UiLocale;
}) {
  const [locale, updateLocale] = useState(() => initialLocale ?? readLocale());
  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <LocaleContext.Provider
      value={{
        locale,
        setLocale: (next) => {
          updateLocale(next);
          try {
            window.localStorage.setItem(storageKey, next);
          } catch {
            // 存储错误不影响当前页面语言。
          }
        },
      }}
    >
      {children}
    </LocaleContext.Provider>
  );
}

export function useUiLocale(): LocaleState {
  return useContext(LocaleContext);
}

export type MessageArgument = string | number | undefined | null;

export type MessagePattern =
  | string
  | { readonly count: number; readonly one: string; readonly other: string };

export function createTranslator<Key extends string>(
  catalog: Readonly<Record<Key, MessagePattern>>,
  locale: UiLocale,
) {
  const numberFormat = new Intl.NumberFormat(locale);
  const plurals = new Intl.PluralRules(locale);
  return (key: Key, ...args: MessageArgument[]): string => {
    const message = catalog[key];
    const count = typeof message === "string" ? undefined : Number(args[message.count - 1]);
    const pattern =
      typeof message === "string"
        ? message
        : plurals.select(count ?? 0) === "one"
          ? message.one
          : message.other;
    return pattern.replace(/\{(\d+)\}/gu, (_, position: string) => {
      const value = args[Number(position) - 1];
      return typeof value === "number" ? numberFormat.format(value) : (value ?? "");
    });
  };
}

export function LanguageSwitch() {
  const { locale, setLocale } = useUiLocale();
  return (
    <button
      type="button"
      className="ui-language-switch"
      onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}
    >
      <span lang="zh-CN" aria-current={locale === "zh-CN" ? "true" : undefined}>
        {localeNames["zh-CN"]}
      </span>
      {" / "}
      <span lang="en" aria-current={locale === "en" ? "true" : undefined}>
        {localeNames.en}
      </span>
    </button>
  );
}
