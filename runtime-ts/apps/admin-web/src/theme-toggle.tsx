import { alignFloating, SwitchIcon, type SwitchIconName } from "@hoox/ui-theme/locale";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import type { ThemePreference } from "./admin-theme.js";
import { useAdminCopy } from "./i18n/copy.js";

const order: readonly ThemePreference[] = ["system", "light", "dark"];
const icons: Record<ThemePreference, SwitchIconName> = {
  system: "monitor",
  light: "sun",
  dark: "moon",
};
const names = { system: "themeSystem", light: "themeLight", dark: "themeDark" } as const;

/** 单个图标按钮，点一次按“跟随系统、日间、夜间”换一档。 */
export function ThemeToggle({
  preference,
  onChoose,
}: {
  readonly preference: ThemePreference;
  readonly onChoose: (choice: ThemePreference) => void;
}) {
  const { t } = useAdminCopy();
  const tipId = useId();
  const tipRef = useRef<HTMLSpanElement>(null);
  const [dismissed, setDismissed] = useState(false);
  const next = order[(order.indexOf(preference) + 1) % order.length] ?? "system";

  const show = () => {
    setDismissed(false);
    const tip = tipRef.current;
    if (tip?.parentElement) alignFloating(tip.parentElement, tip);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") setDismissed(true);
  };

  return (
    <span className="platform-theme-switch">
      <button
        type="button"
        className="ui-switch-button platform-theme-toggle"
        data-preference={preference}
        aria-label={t("themeToggleLabel", t(names[preference]))}
        aria-describedby={tipId}
        onClick={() => onChoose(next)}
        onKeyDown={handleKeyDown}
        onPointerEnter={show}
        onFocus={show}
      >
        <SwitchIcon name={icons[preference]} />
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        className="ui-switch-tip"
        data-dismissed={dismissed || undefined}
      >
        {t("themeToggleHint", t(names[preference]), t(names[next]))}
      </span>
    </span>
  );
}
