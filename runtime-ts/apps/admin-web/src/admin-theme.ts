import { brandForeground, brandingTokens, contrast } from "@hoox/ui-theme/branding";
import { theme as antdTheme, type ThemeConfig } from "antd";
import { useEffect, useLayoutEffect, useState } from "react";
import {
  ADMIN_FONT_BODY,
  ADMIN_FONT_MONO,
  ADMIN_PALETTES,
  type AdminThemeMode,
} from "./styles/theme-tokens.js";

const ADMIN_THEME_STORAGE_KEY = "hoox.admin-theme.v1";

export type { AdminThemeMode };

export type ThemePreference = AdminThemeMode | "system";

export function readThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const stored = window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY);
    return stored === "dark" || stored === "light" ? stored : "system";
  } catch {
    return "system";
  }
}

export function writeAdminThemeMode(mode: ThemePreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, mode);
  } catch {
    // 浏览器禁用本地存储时降级为当前会话内切换。
  }
}

export function applyAdminThemeMode(mode: AdminThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
}

/** 读取、应用并记住主题偏好。同一时刻只应挂载一个使用者，避免旧状态覆盖新选择。 */
export function useAdminTheme() {
  const [preference, setPreference] = useState(readThemePreference);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const update = () => setSystemDark(media.matches);
    media.addEventListener?.("change", update);
    update();
    return () => media.removeEventListener?.("change", update);
  }, []);
  const mode: AdminThemeMode =
    preference === "system" ? (systemDark ? "dark" : "light") : preference;
  useLayoutEffect(() => applyAdminThemeMode(mode), [mode]);
  function choose(choice: ThemePreference) {
    writeAdminThemeMode(choice);
    setPreference(choice);
  }
  return { preference, mode, choose };
}

export function adminBrandColors(color: string) {
  const foreground = brandForeground(color);
  const hover = brandingTokens(color)["--action-primary-hover"] ?? color;
  return {
    colorPrimary: color,
    colorPrimaryHover: contrast(hover, foreground) >= 4.5 ? hover : color,
    colorOnPrimary: foreground,
  };
}

export function buildAntdThemeConfig(
  mode: AdminThemeMode,
  primaryColor: string | null = null,
): ThemeConfig {
  const palette = primaryColor
    ? { ...ADMIN_PALETTES[mode], ...adminBrandColors(primaryColor) }
    : ADMIN_PALETTES[mode];
  const successColor = mode === "dark" ? palette.colorAccent : palette.colorOnAccent;
  return {
    algorithm: mode === "dark" ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: palette.colorPrimary,
      colorPrimaryHover: palette.colorPrimaryHover,
      colorPrimaryActive: palette.colorPrimaryHover,
      colorTextLightSolid: palette.colorOnPrimary,
      colorLink: palette.colorPrimary,
      // 状态色沿用后台语义色板，显式指定底色与描边以避免从深墨绿推算出低对比背景。
      colorInfo: palette.inkSecondary,
      colorInfoBg: palette.surfaceSubtle,
      colorInfoBorder: palette.borderHairline,
      colorSuccess: successColor,
      colorSuccessBg: palette.colorAccentSoft,
      colorSuccessBorder: palette.borderControl,
      colorWarning: palette.colorAlertText,
      colorWarningBg: palette.colorAlertSoft,
      colorWarningBorder: palette.borderControl,
      colorError: palette.colorAlertText,
      colorErrorBg: palette.colorAlertSoft,
      colorErrorBorder: palette.borderControl,
      colorText: palette.inkBody,
      colorTextHeading: palette.inkPrimary,
      colorTextSecondary: palette.inkSecondary,
      colorTextTertiary: palette.inkSubtle,
      colorBgBase: palette.surfaceCanvas,
      colorBgLayout: palette.surfaceCanvas,
      colorBgContainer: palette.surfaceCard,
      colorBgElevated: palette.surfaceCard,
      colorFillAlter: palette.surfaceSubtle,
      colorFillSecondary: palette.surfaceSubtle,
      colorFillTertiary: palette.surfaceHover,
      colorBorder: palette.borderControl,
      colorBorderSecondary: palette.borderHairline,
      borderRadius: 12,
      borderRadiusLG: 20,
      borderRadiusSM: 8,
      fontSize: 14,
      fontWeightStrong: 600,
      controlHeight: 40,
      fontFamily: ADMIN_FONT_BODY,
      fontFamilyCode: ADMIN_FONT_MONO,
    },
    components: {
      Menu: {
        itemBorderRadius: 9999,
        subMenuItemBorderRadius: 9999,
        itemHeight: 36,
        itemMarginInline: 0,
        groupTitleFontSize: 12,
        itemColor: palette.inkSidebar,
        itemHoverColor: palette.inkSidebarActive,
        itemHoverBg: palette.surfaceHover,
        itemSelectedBg: palette.surfaceNavActive,
        itemSelectedColor: palette.inkSidebarActive,
        groupTitleColor: palette.inkSidebarMuted,
        subMenuItemSelectedColor: palette.inkSidebar,
        subMenuItemBg: "transparent",
      },
      Button: {
        controlHeight: 38,
        controlHeightSM: 32,
        borderRadius: 9999,
        borderRadiusSM: 9999,
        borderRadiusLG: 9999,
        fontWeight: 600,
        primaryColor: palette.colorOnPrimary,
        primaryShadow: "none",
        defaultShadow: "none",
        defaultBg: palette.surfaceCard,
        defaultColor: palette.inkPrimary,
        defaultBorderColor: palette.borderControl,
        defaultHoverBorderColor: palette.inkPrimary,
        defaultHoverColor: palette.inkPrimary,
        defaultHoverBg: palette.surfaceCard,
      },
      Modal: {
        borderRadiusLG: 20,
        contentBg: palette.surfaceCard,
        headerBg: palette.surfaceCard,
        titleColor: palette.inkPrimary,
      },
      Drawer: {
        colorBgElevated: palette.surfaceCard,
      },
      Popover: {
        colorBgElevated: palette.surfaceCard,
      },
      Tooltip: {
        colorBgSpotlight: palette.surfaceCard,
        colorTextLightSolid: palette.inkBody,
      },
      Table: {
        headerBg: "transparent",
        headerColor: palette.inkSubtle,
        borderColor: palette.borderHairline,
        rowHoverBg: palette.surfaceSubtle,
      },
      Input: {
        controlHeight: 40,
        borderRadius: 12,
        activeBorderColor: palette.inkPrimary,
        hoverBorderColor: palette.inkSecondary,
      },
      Select: {
        controlHeight: 40,
        borderRadius: 12,
        activeBorderColor: palette.inkPrimary,
        hoverBorderColor: palette.inkSecondary,
      },
      Checkbox:
        mode === "dark"
          ? {
              colorPrimary: palette.colorBrandPine,
              colorPrimaryHover: palette.colorBrandPine,
              colorWhite: palette.colorAccent,
            }
          : {},
      Switch: {
        handleBg: palette.surfaceCard,
        colorPrimary: palette.colorBrandPine,
        colorPrimaryHover: palette.colorBrandPine,
      },
      Tag: {
        borderRadiusSM: 9999,
        colorTextLightSolid: palette.surfaceCard,
      },
    },
  };
}
