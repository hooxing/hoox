import { theme as antdTheme } from "antd";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 Node 校验脚本，无额外类型声明。
import { checkAdminDesignColors, findHardcodedColors } from "../../scripts/check-design-colors.mjs";
import { adminBrandColors, buildAntdThemeConfig } from "../admin-theme.js";
import { ADMIN_PALETTES, type AdminColorPalette } from "./theme-tokens.js";

const adminWebRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

function parseThemeTokens(css: string): Record<"light" | "dark", Record<string, string>> {
  const lightMatch = /:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/u.exec(css);
  const darkMatch = /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/u.exec(css);
  const extract = (block: string | undefined): Record<string, string> => {
    if (!block) return {};
    const out: Record<string, string> = {};
    for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gu)) {
      const key = match[1];
      const value = match[2];
      if (key !== undefined && value !== undefined) {
        out[key] = value.trim().toLowerCase();
      }
    }
    return out;
  };
  return {
    light: extract(lightMatch?.[1]),
    dark: extract(darkMatch?.[1]),
  };
}

function relativeLuminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function opaqueBackground(color: string, underlay: string): string {
  if (color.startsWith("#")) return color;
  const [r = 0, g = 0, b = 0, alpha = 1] = color.slice(5, -1).split(",").map(Number);
  return `#${[r, g, b]
    .map((channel, index) => {
      const offset = 1 + index * 2;
      const base = Number.parseInt(underlay.slice(offset, offset + 2), 16);
      return Math.round(channel * alpha + base * (1 - alpha))
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

describe("管理后台设计规范与颜色守卫", () => {
  it("规范文件以外不出现未豁免的硬编码颜色，且无陈旧豁免条目与外网字体", () => {
    expect(checkAdminDesignColors(adminWebRoot)).toEqual([]);
  });

  it("所有拆分样式中以旧品牌主色作底的规则都保留配套文字色", () => {
    const root = resolve(adminWebRoot, "src/styles");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((entry) => entry.endsWith(".css"))) {
      const css = readFileSync(resolve(root, file), "utf8");
      for (const [, body] of css.matchAll(/\{([^{}]*)\}/gu)) {
        if (!body || !/background(?:-color)?\s*:\s*var\(--action-primary\)/u.test(body)) continue;
        const color = /(?:^|[;\s])color\s*:\s*([^;]+);/u.exec(body)?.[1]?.trim();
        if (color) expect(color, file).toBe("var(--action-primary-text)");
      }
    }
  });

  it("部署品牌色在两套主题的普通与悬停按钮上均保持正文对比度", () => {
    for (const color of ["#111111", "#f5f438", "#777777", "#006ed1"]) {
      const colors = adminBrandColors(color);
      for (const mode of ["light", "dark"] as const) {
        const config = buildAntdThemeConfig(mode, color);
        expect(config.token?.colorPrimary).toBe(color);
        expect(config.components?.Button?.primaryColor).toBe(colors.colorOnPrimary);
        for (const background of [color, colors.colorPrimaryHover]) {
          expect(contrastRatio(colors.colorOnPrimary, background)).toBeGreaterThanOrEqual(4.5);
        }
        expect(buildAntdThemeConfig(mode).token?.colorPrimary).toBe(
          ADMIN_PALETTES[mode].colorPrimary,
        );
      }
    }
  });

  it.each(["light", "dark"] as const)("%s 主题的四种状态提示和标签满足正文对比度", (mode) => {
    for (const primaryColor of [null, "#777777"]) {
      const config = buildAntdThemeConfig(mode, primaryColor);
      const token = antdTheme.getDesignToken(config);
      const statuses = [
        ["success", token.colorSuccess, token.colorSuccessBg],
        ["info", token.colorInfo, token.colorInfoBg],
        ["warning", token.colorWarning, token.colorWarningBg],
        ["error", token.colorError, token.colorErrorBg],
      ] as const;
      for (const [status, accent, background] of statuses) {
        for (const surface of [token.colorBgElevated, token.colorBgLayout]) {
          for (const bg of [surface, opaqueBackground(background, surface)]) {
            for (const color of [token.colorTextHeading, token.colorText, accent]) {
              expect(
                contrastRatio(color, bg),
                `${status}: ${color} / ${bg}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
        const solidTagText =
          config.components?.Tag?.colorTextLightSolid ?? token.colorTextLightSolid;
        expect(contrastRatio(solidTagText, accent), `${status}: solid tag`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
  });

  it("颜色扫描器能拦截 CSS 与 TSX 硬编码色值并放行 CSS 变量与 ID 选择器", () => {
    expect(findHardcodedColors("#root { color: var(--ink-body); }", ".css")).toEqual([]);
    expect(
      findHardcodedColors(".x { color: #176b4d; background: rgba(0, 0, 0, 0.2); }", ".css"),
    ).toEqual([
      { line: 1, literal: "#176b4d" },
      { line: 1, literal: "rgba(" },
    ]);
    expect(findHardcodedColors('const c = "#ff00aa";', ".tsx")).toEqual([
      { line: 1, literal: "#ff00aa" },
    ]);
  });

  it("tokens.css 与 theme-tokens.ts 的亮/暗核心色号逐项一致", () => {
    const css = readFileSync(resolve(adminWebRoot, "src/styles/tokens.css"), "utf8");
    const parsed = parseThemeTokens(css);

    const mapping: readonly (readonly [keyof AdminColorPalette, string])[] = [
      ["colorPrimary", "--color-primary"],
      ["colorPrimaryHover", "--color-primary-hover"],
      ["colorOnPrimary", "--color-on-primary"],
      ["colorBrandPine", "--color-brand-pine"],
      ["colorGreenSoft", "--color-green-soft"],
      ["colorGreenInk", "--color-green-ink"],
      ["colorGreenDot", "--color-green-dot"],
      ["colorAccent", "--color-accent"],
      ["colorAccentSoft", "--color-accent-soft"],
      ["colorOnAccent", "--color-on-accent"],
      ["colorAlert", "--color-alert"],
      ["colorAlertSoft", "--color-alert-soft"],
      ["colorAlertText", "--color-alert-text"],
      ["surfaceCanvas", "--surface-canvas"],
      ["surfaceSidebar", "--surface-sidebar"],
      ["surfaceCard", "--surface-card"],
      ["surfaceSubtle", "--surface-subtle"],
      ["surfaceHover", "--surface-hover"],
      ["surfaceNavActive", "--surface-nav-active"],
      ["inkPrimary", "--ink-primary"],
      ["inkBody", "--ink-body"],
      ["inkSecondary", "--ink-secondary"],
      ["inkSubtle", "--ink-subtle"],
      ["inkSidebar", "--ink-sidebar"],
      ["inkSidebarActive", "--ink-sidebar-active"],
      ["inkSidebarMuted", "--ink-sidebar-muted"],
      ["borderHairline", "--border-hairline"],
      ["borderControl", "--border-control"],
      ["borderSidebar", "--border-sidebar"],
      ["focusOutline", "--focus-outline"],
    ];

    for (const mode of ["light", "dark"] as const) {
      for (const [tsKey, cssVar] of mapping) {
        expect(parsed[mode][cssVar], `${mode}:${cssVar}`).toBe(
          ADMIN_PALETTES[mode][tsKey].toLowerCase(),
        );
      }
    }
  });

  it("所有拆分样式中不将 --color-primary 直接用作文本前景色或焦点轮廓", () => {
    const root = resolve(adminWebRoot, "src/styles");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((entry) => entry.endsWith(".css"))) {
      const css = readFileSync(resolve(root, file), "utf8");
      for (const [, body] of css.matchAll(/\{([^{}]*)\}/gu)) {
        if (!body) continue;
        expect(body, `${file}: color: var(--color-primary)`).not.toMatch(
          /(?:^|[;\s])color\s*:\s*var\(--color-primary\)/u,
        );
        expect(body, `${file}: outline with --color-primary`).not.toMatch(
          /outline\s*:[^;]*var\(--color-primary\)/u,
        );
      }
    }
  });

  it("亮色 Crisp Ivory 与暗色 Neutral Graphite 正文及次级文字对比度全部满足 WCAG AA (≥ 4.5:1)", () => {
    for (const mode of ["light", "dark"] as const) {
      const p = ADMIN_PALETTES[mode];
      const checks: readonly (readonly [string, string, string])[] = [
        ["inkPrimary on surfaceCard", p.inkPrimary, p.surfaceCard],
        ["inkBody on surfaceCard", p.inkBody, p.surfaceCard],
        ["inkBody on surfaceCanvas", p.inkBody, p.surfaceCanvas],
        ["inkSecondary on surfaceCard", p.inkSecondary, p.surfaceCard],
        ["inkSecondary on surfaceCanvas", p.inkSecondary, p.surfaceCanvas],
        ["inkSubtle on surfaceCard", p.inkSubtle, p.surfaceCard],
        ["inkSubtle on surfaceCanvas", p.inkSubtle, p.surfaceCanvas],
        ["inkSidebar on surfaceSidebar", p.inkSidebar, p.surfaceSidebar],
        ["inkSidebarMuted on surfaceSidebar", p.inkSidebarMuted, p.surfaceSidebar],
        ["colorOnPrimary on colorPrimary", p.colorOnPrimary, p.colorPrimary],
        ["colorOnPrimary on colorPrimaryHover", p.colorOnPrimary, p.colorPrimaryHover],
        ["colorOnAccent on colorAccent", p.colorOnAccent, p.colorAccent],
        ["colorGreenInk on surfaceCard", p.colorGreenInk, p.surfaceCard],
        [
          "colorGreenInk on colorGreenSoft",
          p.colorGreenInk,
          opaqueBackground(p.colorGreenSoft, p.surfaceCard),
        ],
        ["colorAlertText on surfaceCard", p.colorAlertText, p.surfaceCard],
      ];
      for (const [label, fg, bg] of checks) {
        expect(contrastRatio(fg, bg), `${mode} ${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
      for (const [label, fg, bg] of [
        ["focusOutline on surfaceCard", p.focusOutline, p.surfaceCard],
        ["colorGreenDot on surfaceCard", p.colorGreenDot, p.surfaceCard],
      ] as const) {
        expect(contrastRatio(fg, bg), `${mode} ${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(
          3,
        );
      }
    }
  });
});
