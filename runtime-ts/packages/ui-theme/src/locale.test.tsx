// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageSwitch, type UiLocale, UiLocaleProvider, useUiLocale } from "./locale.js";

const STORAGE_KEY = "hoox.ui-locale";
const mountedRoots: Root[] = [];

function setNavigatorLanguages(languages: readonly string[] | undefined, language = "en-US") {
  Object.defineProperty(window.navigator, "languages", {
    configurable: true,
    value: languages,
  });
  Object.defineProperty(window.navigator, "language", {
    configurable: true,
    value: language,
  });
}

function mount(element: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push(root);
  act(() => root.render(element));
  return { container, root };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage.clear();
  document.documentElement.lang = "zh-CN";
  setNavigatorLanguages(["en-US"], "en-US");
});

afterEach(() => {
  while (mountedRoots.length > 0) {
    const root = mountedRoots.pop();
    act(() => root?.unmount());
  }
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("UiLocaleProvider 系统默认语言与持久化", () => {
  it.each([
    { languages: ["zh-CN", "en-US"], language: "en-US", expected: "zh-CN" },
    { languages: ["zh-TW", "en"], language: "en-US", expected: "zh-CN" },
    { languages: ["zh-Hans-SG"], language: "en-US", expected: "zh-CN" },
    { languages: ["zh"], language: "en-US", expected: "zh-CN" },
    { languages: ["en-US", "zh-CN"], language: "zh-CN", expected: "en" },
    { languages: ["ja-JP", "zh-CN"], language: "zh-CN", expected: "en" },
    { languages: ["fr-FR"], language: "fr-FR", expected: "en" },
    { languages: [], language: "zh-HK", expected: "zh-CN" },
    { languages: [], language: "de-DE", expected: "en" },
    { languages: undefined, language: "zh-CN", expected: "zh-CN" },
  ] as const)(
    "未手动选择时按 navigator.languages 首选项解析默认语言 ($languages / $language -> $expected) 且不写入存储",
    ({ languages, language, expected }) => {
      setNavigatorLanguages(languages, language);
      const renderedLocales: UiLocale[] = [];

      function Probe() {
        const { locale } = useUiLocale();
        renderedLocales.push(locale);
        return <output data-testid="locale">{locale}</output>;
      }

      const { container } = mount(
        <UiLocaleProvider>
          <Probe />
        </UiLocaleProvider>,
      );

      // 首屏即命中解析结果，不能先渲染错误语言再切换。
      expect(renderedLocales).toEqual([expected]);
      expect(container.querySelector("output")?.textContent).toBe(expected);
      expect(document.documentElement.lang).toBe(expected);
      expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    },
  );

  it("存储中存在无效值时回退系统语言且不覆写存储", () => {
    window.localStorage.setItem(STORAGE_KEY, "ja-JP");
    setNavigatorLanguages(["zh-CN", "en-US"], "zh-CN");

    function Probe() {
      const { locale } = useUiLocale();
      return <output>{locale}</output>;
    }

    const { container } = mount(
      <UiLocaleProvider>
        <Probe />
      </UiLocaleProvider>,
    );

    expect(container.querySelector("output")?.textContent).toBe("zh-CN");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("ja-JP");
  });

  it("只有手动切换才写入存储，之后刷新优先使用手动选择", () => {
    setNavigatorLanguages(["en-US", "zh-CN"], "en-US");

    const first = mount(
      <UiLocaleProvider>
        <LanguageSwitch />
      </UiLocaleProvider>,
    );

    const buttons = first.container.querySelectorAll<HTMLButtonElement>(
      ".ui-language-switch-option",
    );
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.textContent).toBe("中文");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(buttons[1]?.textContent).toBe("EN");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");

    // 点击已选中项不触发写入存储。
    act(() => buttons[1]?.click());
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    // 手动切换到中文后写入存储。
    act(() => buttons[0]?.click());
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");

    // 即使系统首选语言仍是英文，重新挂载后也以手动选择为准。
    const second = mount(
      <UiLocaleProvider>
        <LanguageSwitch />
      </UiLocaleProvider>,
    );
    const reloadedButtons = second.container.querySelectorAll<HTMLButtonElement>(
      ".ui-language-switch-option",
    );
    expect(reloadedButtons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(reloadedButtons[1]?.getAttribute("aria-pressed")).toBe("false");
  });

  it("localStorage 不可用时仍可在当前会话中切换语言", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    setNavigatorLanguages(["zh-CN"], "zh-CN");

    const { container } = mount(
      <UiLocaleProvider>
        <LanguageSwitch />
      </UiLocaleProvider>,
    );
    const enButton = container.querySelector<HTMLButtonElement>(
      '.ui-language-switch-option[lang="en"]',
    );
    expect(enButton?.getAttribute("aria-pressed")).toBe("false");
    act(() => enButton?.click());
    expect(enButton?.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.lang).toBe("en");
  });
});

describe("LanguageSwitch 共享切换组件", () => {
  it("菜单行形态展示地球图标、单一当前语言标签和分段切换，且支持键盘导航", () => {
    setNavigatorLanguages(["zh-CN"], "zh-CN");
    const { container } = mount(
      <UiLocaleProvider>
        <LanguageSwitch variant="menu-item" />
      </UiLocaleProvider>,
    );

    const label = container.querySelector(".ui-language-switch-label");
    expect(label?.textContent).toBe("语言");
    expect(label?.querySelector("svg[aria-hidden='true']")).not.toBeNull();

    const group = container.querySelector('[role="group"]');
    expect(group?.getAttribute("aria-labelledby")).toBe(label?.id);

    const [zhButton, enButton] = [
      ...container.querySelectorAll<HTMLButtonElement>(".ui-language-switch-option"),
    ];
    expect(zhButton?.getAttribute("aria-pressed")).toBe("true");
    expect(enButton?.getAttribute("aria-pressed")).toBe("false");

    // 方向键可在分段选项间移动焦点。
    act(() => {
      zhButton?.focus();
      zhButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.activeElement).toBe(enButton);

    act(() => {
      enButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(document.activeElement).toBe(zhButton);

    // 切换到英文后，左侧标签仅显示 "Language"。
    act(() => enButton?.click());
    expect(label?.textContent).toBe("Language");
    expect(enButton?.getAttribute("aria-pressed")).toBe("true");
    expect(zhButton?.getAttribute("aria-pressed")).toBe("false");
  });

  it("紧凑形态提供可读分组名称并保持默认零参数用法兼容", () => {
    setNavigatorLanguages(["en-US"], "en-US");
    const { container } = mount(
      <UiLocaleProvider>
        <LanguageSwitch />
      </UiLocaleProvider>,
    );

    const group = container.querySelector('[role="group"]');
    expect(group?.getAttribute("aria-label")).toBe("Language");
    expect(container.querySelector(".ui-language-switch-label")).toBeNull();

    const zhButton = container.querySelector<HTMLButtonElement>(
      '.ui-language-switch-option[lang="zh-CN"]',
    );
    act(() => zhButton?.click());
    expect(group?.getAttribute("aria-label")).toBe("语言");
  });
});
