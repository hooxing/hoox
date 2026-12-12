export type UiLocale = "zh-CN" | "en";

const storageKey = "hoox.ui-locale";

export function readUiLocale(fallback?: UiLocale): UiLocale {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // 存储不可用时按浏览器首选语言显示。
  }
  if (fallback) return fallback;
  if (typeof navigator === "undefined") return "en";
  const primary = navigator.languages?.find((tag) => tag.trim()) ?? navigator.language ?? "";
  return /^zh(?:[-_]|$)/iu.test(primary.trim()) ? "zh-CN" : "en";
}

export function saveUiLocale(locale: UiLocale): void {
  try {
    window.localStorage.setItem(storageKey, locale);
  } catch {
    // 存储错误不影响当前页面语言。
  }
}
