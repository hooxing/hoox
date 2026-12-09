/**
 * Hoox 管理后台设计令牌 TypeScript 镜像（与 src/styles/tokens.css 保持逐值一致）。
 * 仅供 Ant Design ConfigProvider 与令牌一致性测试读取，不在业务组件中直接写死颜色。
 */

export type AdminThemeMode = "light" | "dark";

export interface AdminColorPalette {
  readonly colorPrimary: string;
  readonly colorPrimaryHover: string;
  readonly colorOnPrimary: string;
  readonly colorBrandPine: string;
  readonly colorAccent: string;
  readonly colorAccentSoft: string;
  readonly colorOnAccent: string;
  readonly colorAlert: string;
  readonly colorAlertSoft: string;
  readonly colorAlertText: string;
  readonly surfaceCanvas: string;
  readonly surfaceSidebar: string;
  readonly surfaceCard: string;
  readonly surfaceSubtle: string;
  readonly surfaceHover: string;
  readonly surfaceNavActive: string;
  readonly inkPrimary: string;
  readonly inkBody: string;
  readonly inkSecondary: string;
  readonly inkSubtle: string;
  readonly inkSidebar: string;
  readonly inkSidebarActive: string;
  readonly inkSidebarMuted: string;
  readonly borderHairline: string;
  readonly borderControl: string;
  readonly borderSidebar: string;
  readonly focusOutline: string;
}

export const ADMIN_FONT_BODY =
  '"Geist Variable", "Geist", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif';

export const ADMIN_FONT_MONO =
  '"JetBrains Mono Variable", "JetBrains Mono", "SFMono-Regular", ui-monospace, monospace';

export const ADMIN_PALETTES: Readonly<Record<AdminThemeMode, AdminColorPalette>> = {
  light: {
    colorPrimary: "#0b3d2e",
    colorPrimaryHover: "#082e22",
    colorOnPrimary: "#ffffff",
    colorBrandPine: "#0b3d2e",
    colorAccent: "#dce66a",
    colorAccentSoft: "#f2f6c8",
    colorOnAccent: "#0b3d2e",
    colorAlert: "#f26b3a",
    colorAlertSoft: "#fef0eb",
    colorAlertText: "#a63811",
    surfaceCanvas: "#f4f5f3",
    surfaceSidebar: "#ffffff",
    surfaceCard: "#ffffff",
    surfaceSubtle: "#f5f7f5",
    surfaceHover: "#eef1ee",
    surfaceNavActive: "#f1f4f1",
    inkPrimary: "#0b3d2e",
    inkBody: "#1e2e28",
    inkSecondary: "#4e5e58",
    inkSubtle: "#5d6c66",
    inkSidebar: "#4e5e58",
    inkSidebarActive: "#0b3d2e",
    inkSidebarMuted: "#6a7872",
    borderHairline: "#e6eae7",
    borderControl: "#cfd7d3",
    borderSidebar: "#e8ece9",
    focusOutline: "#0b3d2e",
  },
  dark: {
    colorPrimary: "#dce66a",
    colorPrimaryHover: "#e5ee82",
    colorOnPrimary: "#0b3d2e",
    colorBrandPine: "#0e4a38",
    colorAccent: "#dce66a",
    colorAccentSoft: "rgba(220, 230, 106, 0.065)",
    colorOnAccent: "#0b3d2e",
    colorAlert: "#f26b3a",
    colorAlertSoft: "rgba(242, 107, 58, 0.16)",
    colorAlertText: "#ff9f7d",
    surfaceCanvas: "#111214",
    surfaceSidebar: "#0c0d0f",
    surfaceCard: "#181a1d",
    surfaceSubtle: "#202328",
    surfaceHover: "#252930",
    surfaceNavActive: "#1f2227",
    inkPrimary: "#f5f6f7",
    inkBody: "#e1e4e8",
    inkSecondary: "#a5acb6",
    inkSubtle: "#8e96a2",
    inkSidebar: "#b0b7c1",
    inkSidebarActive: "#f5f6f7",
    inkSidebarMuted: "#878f9b",
    borderHairline: "#262930",
    borderControl: "#363a43",
    borderSidebar: "#1e2025",
    focusOutline: "#dce66a",
  },
};
