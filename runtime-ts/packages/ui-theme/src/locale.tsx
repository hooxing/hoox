import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { localeNames, localeSwitchLabels } from "./locale-copy.js";
import { readUiLocale, saveUiLocale, type UiLocale } from "./locale-preference.js";
import { SwitchIcon } from "./switch-icon.js";

export type { UiLocale } from "./locale-preference.js";
export { SwitchIcon, type SwitchIconName } from "./switch-icon.js";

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
  leading,
  direction = "down",
}: {
  readonly variant?: "compact" | "menu-item";
  readonly className?: string;
  /** 紧凑形态下与语言按钮同处一个胶囊的前置控件（如主题按钮）。 */
  readonly leading?: ReactNode;
  readonly direction?: "down" | "up";
} = {}) {
  return variant === "menu-item" ? (
    <LanguageSegments {...(className === undefined ? {} : { className })} />
  ) : (
    <LanguageMenu
      {...(className === undefined ? {} : { className })}
      leading={leading}
      direction={direction}
    />
  );
}

/** 账号菜单里的两段按钮：菜单内不再嵌套下拉。 */
function LanguageSegments({ className }: { readonly className?: string }) {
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
          {localeNames[option]}
        </button>
      );
    });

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

/** 浮层默认右对齐；锚点在视口左半时改为左对齐，避免伸出视口或压到侧栏下面。 */
export function alignFloating(anchor: Element, floating: HTMLElement) {
  const { left, width } = anchor.getBoundingClientRect();
  if (left + width / 2 < window.innerWidth / 2) floating.dataset.align = "start";
  else delete floating.dataset.align;
}

/** 图标加当前语言名的按钮，点开后在菜单里选择；窄屏只留图标。 */
function LanguageMenu({
  className,
  leading,
  direction = "down",
}: {
  readonly className?: string;
  readonly leading?: ReactNode;
  readonly direction?: "down" | "up";
}) {
  const { locale, setLocale } = useUiLocale();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const label = localeSwitchLabels[locale];

  useLayoutEffect(() => {
    if (!open) return;
    if (rootRef.current && menuRef.current) alignFloating(rootRef.current, menuRef.current);
    itemRefs.current[localeOptions.indexOf(locale)]?.focus();
  }, [open, locale]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  const close = () => {
    triggerRef.current?.focus();
    setOpen(false);
  };
  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = localeOptions.length;
    const index = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = {
      ArrowDown: (index + 1) % count,
      ArrowUp: (index + count - 1) % count,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (nextIndex !== undefined) {
      event.preventDefault();
      itemRefs.current[nextIndex]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      // 先把焦点交还按钮，再让浏览器按默认顺序移到下一个控件。
      close();
    }
  };

  const classes = ["ui-switch-capsule", "ui-language-switch", "ui-language-switch--compact"];
  if (className) classes.push(className);
  return (
    <div
      className={classes.join(" ")}
      data-direction={direction === "up" ? "up" : undefined}
      ref={rootRef}
    >
      {leading}
      <button
        ref={triggerRef}
        type="button"
        className="ui-switch-button ui-language-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${label}${locale === "en" ? ": " : "："}${localeNames[locale]}`}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        <SwitchIcon name="languages" />
        <span className="ui-switch-text">{localeNames[locale]}</span>
        <SwitchIcon name="chevron-down" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          className="ui-switch-menu"
          aria-label={label}
          onKeyDown={handleMenuKeyDown}
        >
          {localeOptions.map((option, index) => (
            <button
              key={option}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              role="menuitemradio"
              className="ui-switch-menu-option"
              tabIndex={-1}
              lang={option}
              aria-checked={locale === option}
              onClick={() => {
                if (locale !== option) setLocale(option);
                close();
              }}
            >
              {localeNames[option]}
              <SwitchIcon name="check" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
