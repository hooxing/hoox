import { readUiLocale, saveUiLocale, type UiLocale } from "@hoox/ui-theme/locale-preference";
import copy from "./copy.json" with { type: "json" };

const documentRoot = document.documentElement;
const sourceLocale = documentRoot.lang === "en" ? "en" : "zh-CN";
const en = new Map(Object.entries({ ...copy, 隐私: "Privacy", 条款: "Terms" }));
const zhByEnglish = new Map([...en].map(([key, value]) => [value.trim(), key]));
const listeners = new Set<() => void>();
const bindings: Array<() => void> = [];
let locale: UiLocale = sourceLocale;
let scrollAnchor: { element: Element; top: number } | undefined;
let anchorTimeout: ReturnType<typeof setTimeout> | undefined;

export function tr(text: string): string {
  return locale === "en" ? (en.get(text) ?? text) : text;
}

export function onLocaleChange(listener: () => void): void {
  listeners.add(listener);
}

function bind(value: string | null, write: (translated: string) => void): void {
  if (value === null) return;
  const normalized = value.trim().replace(/\s+/gu, " ");
  const key = sourceLocale === "en" ? zhByEnglish.get(normalized) : normalized;
  if (key !== undefined && en.has(key)) {
    bindings.push(() =>
      write(locale === sourceLocale ? value : value.replace(value.trim(), () => tr(key))),
    );
  }
}

const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
for (let text = walker.nextNode(); text; text = walker.nextNode()) {
  const node = text;
  bind(node.nodeValue, (value) => {
    node.nodeValue = value;
  });
}
for (const attribute of ["aria-label", "data-preview-title"]) {
  for (const element of document.querySelectorAll(`[${attribute}]`)) {
    bind(element.getAttribute(attribute), (value) => element.setAttribute(attribute, value));
  }
}

const titleKey = "Hoox：通用型、更好评测、能持续迭代的云端 Agent 平台";
const descriptionKey =
  "Hoox 是开源、可自己部署的通用型云端 Agent 平台：创建 Agent，做评测、分析运行记录，用自带客户端、SDK 或 API 交给客户，再让 Claude Code、Codex 通过 CLI 持续改进。";
const shareImages = {
  "zh-CN": "/brand/hoox-open-graph.png",
  en: "/brand/hoox-open-graph-en.png",
};
const metaEntries = [
  [
    'meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]',
    () => tr(descriptionKey),
  ],
  [
    'meta[property="og:title"], meta[name="twitter:title"], meta[property="og:image:alt"], meta[name="twitter:image:alt"]',
    () => tr(titleKey),
  ],
  ['meta[property="og:locale"]', () => (locale === "en" ? "en_US" : "zh_CN")],
  ['meta[property="og:image"], meta[name="twitter:image"]', () => shareImages[locale]],
] as const;
function updateMetadata() {
  document.title = tr(titleKey);
  for (const [selector, value] of metaEntries) {
    for (const meta of document.head.querySelectorAll<HTMLMetaElement>(selector)) {
      const text = value();
      meta.content =
        text.startsWith("/") && meta.content.startsWith("http")
          ? new URL(text, meta.content).href
          : text;
    }
  }
}

function clearAnchor() {
  scrollAnchor = undefined;
  documentRoot.classList.remove("is-changing-language");
}
for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
  window.addEventListener(event, clearAnchor, { passive: true });
}
export function restoreScroll() {
  if (!scrollAnchor) return;
  const { element, top } = scrollAnchor;
  const distance = element.getBoundingClientRect().top - top;
  if (Math.abs(distance) > 0.5) window.scrollBy({ top: distance, behavior: "instant" });
}

const switches = document.querySelectorAll(".landing-language");
function applyLocale(next: UiLocale, manual = false) {
  if (next === locale) return;
  if (manual) {
    const landmarks = document.querySelectorAll("main, main > section, .preview-slot, footer");
    const element =
      document.activeElement?.closest(".landing-language") ??
      [...landmarks].filter((landmark) => landmark.getBoundingClientRect().top <= 24).at(-1) ??
      document.body;
    scrollAnchor = { element, top: element.getBoundingClientRect().top };
    documentRoot.classList.add("is-changing-language");
    clearTimeout(anchorTimeout);
    anchorTimeout = setTimeout(clearAnchor, 1800);
    saveUiLocale(next);
  }
  locale = next;
  documentRoot.lang = locale;
  for (const update of bindings) update();
  for (const group of switches) {
    for (const option of group.querySelectorAll("button")) {
      option.setAttribute("aria-pressed", String(option.lang === locale));
    }
  }
  updateMetadata();
  for (const listener of listeners) listener();
  restoreScroll();
}

for (const group of switches) {
  const options = [...group.querySelectorAll("button")];
  options.forEach((button, index) => {
    button.addEventListener("click", () =>
      applyLocale(button.lang === "en" ? "en" : "zh-CN", true),
    );
    button.addEventListener("keydown", (event) => {
      const indexByKey: Readonly<Record<string, number>> = {
        ArrowRight: 1 - index,
        ArrowDown: 1 - index,
        ArrowLeft: 1 - index,
        ArrowUp: 1 - index,
        Home: 0,
        End: 1,
      };
      const target = indexByKey[event.key];
      if (target === undefined) return;
      event.preventDefault();
      options[target]?.focus();
    });
  });
}

applyLocale(readUiLocale(sourceLocale === "en" ? "en" : undefined));
