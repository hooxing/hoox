import {
  type BrandConfiguration,
  type BrandModule,
  DEFAULT_BRANDING,
  normalizeBranding,
} from "@hoox/protocol";
import {
  createContext,
  type ImgHTMLAttributes,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { type ThemeMode, useUiTheme } from "./src/theme.js";

const BrandContext = createContext({
  configuration: DEFAULT_BRANDING,
  update: (_configuration: BrandConfiguration): void => {},
  defaultTokens: {} as Record<string, string>,
});
export const useBranding = () => useContext(BrandContext);
export function BrandLogo({
  showName = true,
  darkSrc,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & {
  readonly showName?: boolean;
  /** 仅在默认 Hoox 品牌且处于夜间模式时替换展示资源；自定义 Logo 保持原样。 */
  readonly darkSrc?: string;
}) {
  const { configuration } = useBranding();
  const { mode } = useUiTheme();
  const custom = configuration.productName !== "Hoox" || configuration.logoDataUrl !== null;
  if (!custom) {
    const resolvedSrc = mode === "dark" && darkSrc !== undefined ? darkSrc : props.src;
    return <img {...props} src={resolvedSrc} alt={props.alt ?? ""} />;
  }
  if (!showName)
    return <img {...props} src={configuration.logoDataUrl ?? props.src} alt={props.alt ?? ""} />;
  return (
    <span className="custom-brand-logo">
      {configuration.logoDataUrl && <img {...props} src={configuration.logoDataUrl} alt="" />}
      <span>{configuration.productName}</span>
    </span>
  );
}
export function moduleVisible(configuration: BrandConfiguration, module: BrandModule): boolean {
  return !configuration.hiddenModules.includes(module);
}
export function BrandingProvider({
  children,
  initial,
  load = true,
  manageTitle = true,
}: {
  readonly children: ReactNode;
  readonly initial?: BrandConfiguration;
  readonly load?: boolean;
  readonly manageTitle?: boolean;
}) {
  const { mode } = useUiTheme();
  const [configuration, update] = useState(() => normalizeBranding(initial ?? DEFAULT_BRANDING));
  const [defaultTokens] = useState(() => {
    if (typeof document === "undefined") return {};
    const computed = getComputedStyle(document.documentElement);
    return Object.fromEntries(
      Object.keys(brandingTokens("#000000"))
        .map((key) => [key, computed.getPropertyValue(key)])
        .filter(([, value]) => value),
    );
  });
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    void fetch("/api/v1/public/branding", {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("BRANDING_UNAVAILABLE");
        const envelope = (await response.json()) as { data: unknown };
        if (!controller.signal.aborted) update(normalizeBranding(envelope.data));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    const root = document.documentElement;
    const originalTitle = document.title;
    const tokens = brandingTokens(configuration.primaryColor, mode);
    const previous = Object.keys(tokens).map(
      (key) => [key, root.style.getPropertyValue(key)] as const,
    );
    for (const [key, value] of Object.entries(tokens)) root.style.setProperty(key, value);
    if (manageTitle && configuration.productName !== "Hoox")
      document.title = originalTitle.replace("Hoox", () => configuration.productName);
    const icons = Array.from(
      document.querySelectorAll<HTMLLinkElement>('link[rel="icon"],link[rel="apple-touch-icon"]'),
    );
    const previousIcons = icons.map(
      (icon) => [icon, icon.getAttribute("href"), icon.getAttribute("type")] as const,
    );
    if (configuration.logoDataUrl)
      for (const icon of icons) {
        icon.href = configuration.logoDataUrl;
        icon.removeAttribute("type");
      }
    return () => {
      if (manageTitle) document.title = originalTitle;
      for (const [key, value] of previous) {
        if (value) root.style.setProperty(key, value);
        else root.style.removeProperty(key);
      }
      for (const [icon, href, type] of previousIcons) {
        if (href === null) icon.removeAttribute("href");
        else icon.setAttribute("href", href);
        if (type === null) icon.removeAttribute("type");
        else icon.setAttribute("type", type);
      }
    };
  }, [configuration, manageTitle, mode]);
  return (
    <BrandContext.Provider value={{ configuration, update, defaultTokens }}>
      {children}
    </BrandContext.Provider>
  );
}
export function BrandingFooter({ label = "平台链接" }: { readonly label?: string } = {}) {
  const { configuration } = useBranding();
  return configuration.footerLinks.length === 0 ? null : (
    <footer className="branding-footer" role="contentinfo" aria-label={label}>
      {configuration.footerLinks.map((link) => (
        <a
          key={`${link.text}:${link.url}`}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {link.text}
        </a>
      ))}
    </footer>
  );
}

const DARK_OVERLAY_SURFACE = "#23272d";
const DARK_RAISED_SURFACE = "#1e2126";
const DARK_SOFT_LIGHT_TARGET: readonly [number, number, number] = [232, 236, 234];

export function brandingTokens(
  color: string | null,
  mode: ThemeMode = "light",
): Record<string, string> {
  if (color === null) return {};
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new TypeError("品牌主色必须是六位十六进制颜色");
  if (mode === "dark") {
    let action = color;
    // 暗底下若主色过暗，向柔白提亮直至按钮在抬升表面上达到 3:1 可辨识度。
    for (let step = 0; step < 32 && contrast(action, DARK_RAISED_SURFACE) < 3; step += 1) {
      action = mixRgb(action, DARK_SOFT_LIGHT_TARGET, 0.14);
    }
    const foreground = brandForeground(action);
    const hover = mix(action, foreground === "#ffffff" ? 0 : 255, 0.12);
    const active = mix(action, foreground === "#ffffff" ? 0 : 255, 0.24);
    let accent = color;
    for (let step = 0; step < 32 && contrast(accent, DARK_OVERLAY_SURFACE) < 4.5; step += 1) {
      accent = mixRgb(accent, DARK_SOFT_LIGHT_TARGET, 0.14);
    }
    return {
      "--brand-green": accent,
      "--action-primary": action,
      "--action-primary-hover": hover,
      "--action-primary-active": active,
      "--action-primary-text": foreground,
      "--action-primary-link": accent,
      "--focus-color": accent,
      "--focus-ring": `${accent}47`,
    };
  }
  const foreground = brandForeground(color);
  const hover = mix(color, foreground === "#ffffff" ? 0 : 255, 0.12);
  const active = mix(color, foreground === "#ffffff" ? 0 : 255, 0.24);
  let accent = color;
  while (contrast(accent, "#f2f0ed") < 4.5) accent = mix(accent, 0, 0.1);
  return {
    "--brand-green": accent,
    "--action-primary": color,
    "--action-primary-hover": hover,
    "--action-primary-active": active,
    "--action-primary-text": foreground,
    "--action-primary-link": accent,
    "--focus-color": accent,
    "--focus-ring": `${accent}2e`,
  };
}
export function brandForeground(color: string): string {
  return contrast(color, "#ffffff") >= contrast(color, "#000000") ? "#ffffff" : "#000000";
}
export function contrast(first: string, second: string): number {
  const luminance = (color: string) =>
    channels(color)
      .map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      })
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const firstLuminance = luminance(first);
  const secondLuminance = luminance(second);
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}
function channels(color: string): number[] {
  return [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16));
}
function mix(color: string, target: number, weight: number): string {
  return mixRgb(color, [target, target, target], weight);
}
function mixRgb(color: string, target: readonly [number, number, number], weight: number): string {
  return `#${channels(color)
    .map((channel, index) =>
      Math.round(channel * (1 - weight) + (target[index] ?? 0) * weight)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}
