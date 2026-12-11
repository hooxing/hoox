import type { UiLocale } from "@hoox/ui-theme/locale";

// 管理端时间展示的唯一实现。缺失值显示 "—"；无法解析的字符串原样返回，
// 避免丢失后端给出的原始时间信息。
export function formatTimestamp(value: string | undefined, locale: UiLocale = "zh-CN"): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : date.toLocaleString(locale, locale === "zh-CN" ? { hour12: false } : undefined);
}
