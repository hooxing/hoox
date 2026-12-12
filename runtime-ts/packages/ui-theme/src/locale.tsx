import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { localeNames, localeShortNames, localeSwitchLabels } from "./locale-copy.js";
import { readUiLocale, saveUiLocale, type UiLocale } from "./locale-preference.js";
export type { UiLocale } from "./locale-preference.js";

type LocaleState = {
  readonly locale: UiLocale;
  readonly setLocale: (locale: UiLocale) => void;
};

const localeOptions: readonly UiLocale[] = ["zh-CN", "en"];
const LocaleContext = createContext<LocaleState>({ locale: "zh-CN", setLocale: () => {} });

export function UiLocaleProvider({
  children,
  initialLocale,
}: {
  readonly children: ReactNode;
  readonly initialLocale?: UiLocale;
}) {
  // 首次渲染同步解析语言，避免首屏先渲染默认文案再闪烁切换。
  const [locale, updateLocale] = useState(() => initialLocale ?? readUiLocale());
  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <LocaleContext.Provider
      value={{
        locale,
        setLocale: (next) => {
          updateLocale(next);
          saveUiLocale(next);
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

export function LanguageSwitch({
  variant = "compact",
  className,
}: {
  readonly variant?: "compact" | "menu-item";
  readonly className?: string;
} = {}) {
  const { locale, setLocale } = useUiLocale();
  const labelId = useId();
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const label = localeSwitchLabels[locale];

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    let nextIndex: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % localeOptions.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + localeOptions.length) % localeOptions.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = localeOptions.length - 1;
    }
    if (nextIndex === undefined) return;
    event.preventDefault();
    buttonRefs.current[nextIndex]?.focus();
  };

  const renderOptions = () =>
    localeOptions.map((option, index) => {
      const selected = locale === option;
      return (
        <button
          key={option}
          ref={(element) => {
            buttonRefs.current[index] = element;
          }}
          type="button"
          className="ui-language-switch-option"
          lang={option}
          title={localeNames[option]}
          aria-pressed={selected}
          onClick={() => {
            if (!selected) setLocale(option);
          }}
          onKeyDown={(event) => handleKeyDown(index, event)}
        >
          {localeShortNames[option]}
        </button>
      );
    });

  if (variant === "menu-item") {
    const classes = ["ui-language-switch", "ui-language-switch--menu-item", className]
      .filter(Boolean)
      .join(" ");
    return (
      <div className={classes}>
        <span className="ui-language-switch-label" id={labelId}>
          <svg
            className="ui-language-switch-icon"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
            <path d="M2 12h20" />
          </svg>
          <span>{label}</span>
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: fieldset 的默认布局与菜单行样式冲突，使用 role=group 保持同一行的分段控件。 */}
        <div className="ui-language-switch-segments" role="group" aria-labelledby={labelId}>
          {renderOptions()}
        </div>
      </div>
    );
  }

  const classes = ["ui-language-switch", "ui-language-switch--compact", className]
    .filter(Boolean)
    .join(" ");
  return (
    // biome-ignore lint/a11y/useSemanticElements: 紧凑分段控件需要行内布局，fieldset 的默认布局不适用。
    <div className={classes} role="group" aria-label={label}>
      {renderOptions()}
    </div>
  );
}
