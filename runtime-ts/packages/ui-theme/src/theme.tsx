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
import {
  alignFloating,
  LanguageSwitch,
  SwitchIcon,
  type SwitchIconName,
  useUiLocale,
} from "./locale.js";
import { themeOptionLabels, themeSwitchCopy } from "./locale-copy.js";

export type ThemeMode = "light" | "dark";
export type ThemePreference = ThemeMode | "system";

const themeOrder: readonly ThemePreference[] = ["system", "light", "dark"];
const themeIcons: Readonly<Record<ThemePreference, SwitchIconName>> = {
  system: "monitor",
  light: "sun",
  dark: "moon",
};

export function readThemePreference(storageKey: string): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const stored = window.localStorage.getItem(storageKey);
    return stored === "dark" || stored === "light" ? stored : "system";
  } catch {
    return "system";
  }
}

export function writeThemePreference(storageKey: string, mode: ThemePreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, mode);
  } catch {
    // 浏览器禁用本地存储时降级为当前会话内切换。
  }
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
}

interface ThemeState {
  readonly preference: ThemePreference;
  readonly mode: ThemeMode;
  readonly choose: (choice: ThemePreference) => void;
}

/** 读取、应用并记住主题偏好；单页只应存在一个活跃持有者，避免多个来源相互覆盖。 */
export function useThemePreference(storageKey: string): ThemeState {
  const [preference, setPreference] = useState<ThemePreference>(() =>
    readThemePreference(storageKey),
  );
  const [systemDark, setSystemDark] = useState(
    () =>
      typeof window !== "undefined" &&
      (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false),
  );

  useEffect(() => {
    const media =
      typeof window === "undefined"
        ? undefined
        : window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const update = () => setSystemDark(media.matches);
    media.addEventListener?.("change", update);
    update();
    return () => media.removeEventListener?.("change", update);
  }, []);

  const mode: ThemeMode = preference === "system" ? (systemDark ? "dark" : "light") : preference;

  useLayoutEffect(() => applyThemeMode(mode), [mode]);

  function choose(choice: ThemePreference) {
    writeThemePreference(storageKey, choice);
    setPreference(choice);
  }

  return { preference, mode, choose };
}

const ThemeContext = createContext<ThemeState>({
  preference: "system",
  mode: "light",
  choose: () => {},
});

export function UiThemeProvider({
  storageKey,
  children,
}: {
  readonly storageKey: string;
  readonly children: ReactNode;
}) {
  const value = useThemePreference(storageKey);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useUiTheme(): ThemeState {
  return useContext(ThemeContext);
}

/** 单个图标按钮，点一次按“跟随系统 → 日间 → 夜间”循环切换。 */
function ThemeToggle({
  preference,
  onChoose,
  buttonClassName,
}: {
  readonly preference: ThemePreference;
  readonly onChoose: (choice: ThemePreference) => void;
  readonly buttonClassName?: string;
}) {
  const { locale } = useUiLocale();
  const tipId = useId();
  const tipRef = useRef<HTMLSpanElement>(null);
  const [dismissed, setDismissed] = useState(false);
  const next = themeOrder[(themeOrder.indexOf(preference) + 1) % themeOrder.length] ?? "system";
  const names = themeOptionLabels[locale];
  const copy = themeSwitchCopy[locale];

  const show = () => {
    setDismissed(false);
    const tip = tipRef.current;
    if (tip?.parentElement) alignFloating(tip.parentElement, tip);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") setDismissed(true);
  };

  const buttonClasses = ["ui-switch-button", "ui-theme-toggle", buttonClassName]
    .filter(Boolean)
    .join(" ");
  return (
    <span className="ui-theme-switch">
      <button
        type="button"
        className={buttonClasses}
        data-preference={preference}
        aria-label={copy.label(names[preference])}
        aria-describedby={tipId}
        onClick={() => onChoose(next)}
        onKeyDown={handleKeyDown}
        onPointerEnter={show}
        onFocus={show}
      >
        <SwitchIcon name={themeIcons[preference]} />
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        className="ui-switch-tip"
        data-dismissed={dismissed || undefined}
      >
        {copy.hint(names[preference], names[next])}
      </span>
    </span>
  );
}

/** 管理后台与用户端共用的「主题＋语言」合一圆角胶囊。 */
export function ThemeLanguageSwitch({
  preference,
  onChoose,
  className,
  toggleClassName,
  direction = "down",
}: {
  readonly preference?: ThemePreference;
  readonly onChoose?: (choice: ThemePreference) => void;
  readonly className?: string;
  readonly toggleClassName?: string;
  readonly direction?: "down" | "up";
} = {}) {
  const context = useUiTheme();
  const activePreference = preference ?? context.preference;
  const handleChoose = onChoose ?? context.choose;
  return (
    <LanguageSwitch
      {...(className === undefined ? {} : { className })}
      direction={direction}
      leading={
        <ThemeToggle
          preference={activePreference}
          onChoose={handleChoose}
          {...(toggleClassName === undefined ? {} : { buttonClassName: toggleClassName })}
        />
      }
    />
  );
}
