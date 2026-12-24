// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UiLocaleProvider } from "./locale.js";
import {
  applyThemeMode,
  readThemePreference,
  ThemeLanguageSwitch,
  UiThemeProvider,
  useUiTheme,
  writeThemePreference,
} from "./theme.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function installMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches() {
      return matches;
    },
    addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
  }));
  return {
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next } as MediaQueryListEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

describe("共享主题偏好与合一胶囊", () => {
  const storageKey = "hoox.test-theme.v1";

  afterEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    vi.unstubAllGlobals();
  });

  it("默认跟随系统并响应系统外观变化", async () => {
    const media = installMatchMedia(true);
    const host = document.createElement("div");
    const root = createRoot(host);
    function Probe() {
      const { preference, mode } = useUiTheme();
      return <output>{`${preference}:${mode}`}</output>;
    }
    try {
      await act(async () =>
        root.render(
          <UiThemeProvider storageKey={storageKey}>
            <Probe />
          </UiThemeProvider>,
        ),
      );
      expect(readThemePreference(storageKey)).toBe("system");
      expect(host.textContent).toBe("system:dark");
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");

      await act(async () => media.setMatches(false));
      expect(host.textContent).toBe("system:light");
      expect(document.documentElement.dataset.theme).toBe("light");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("合一胶囊循环切换主题、持久化偏好并支持向上展开与双语切换", async () => {
    installMatchMedia(false);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <UiThemeProvider storageKey={storageKey}>
            <UiLocaleProvider initialLocale="zh-CN">
              <ThemeLanguageSwitch direction="up" />
            </UiLocaleProvider>
          </UiThemeProvider>,
        ),
      );
      const capsule = host.querySelector<HTMLElement>(".ui-switch-capsule");
      expect(capsule?.dataset.direction).toBe("up");
      const themeButton = host.querySelector<HTMLButtonElement>(".ui-theme-toggle");
      expect(themeButton?.dataset.preference).toBe("system");
      expect(themeButton?.getAttribute("aria-label")).toBe("切换主题，当前：跟随系统");

      await act(async () => themeButton?.click());
      expect(themeButton?.dataset.preference).toBe("light");
      expect(window.localStorage.getItem(storageKey)).toBe("light");
      expect(document.documentElement.dataset.theme).toBe("light");

      await act(async () => themeButton?.click());
      expect(themeButton?.dataset.preference).toBe("dark");
      expect(window.localStorage.getItem(storageKey)).toBe("dark");
      expect(document.documentElement.dataset.theme).toBe("dark");

      await act(async () => host.querySelector<HTMLButtonElement>(".ui-language-trigger")?.click());
      await act(async () =>
        host.querySelector<HTMLButtonElement>('.ui-switch-menu button[lang="en"]')?.click(),
      );
      expect(themeButton?.getAttribute("aria-label")).toBe("Switch theme, current: Dark");

      await act(async () => themeButton?.click());
      expect(themeButton?.dataset.preference).toBe("system");
      expect(window.localStorage.getItem(storageKey)).toBe("system");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("读写助手可单独持久化并同步根元素主题属性", () => {
    writeThemePreference(storageKey, "dark");
    expect(readThemePreference(storageKey)).toBe("dark");
    applyThemeMode("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });
});
