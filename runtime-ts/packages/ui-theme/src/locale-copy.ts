export const localeNames = {
  "zh-CN": "中文",
  en: "English",
} as const;

export const localeSwitchLabels = {
  "zh-CN": "语言",
  en: "Language",
} as const;

export const themeOptionLabels = {
  "zh-CN": { system: "跟随系统", light: "日间", dark: "夜间" },
  en: { system: "System", light: "Light", dark: "Dark" },
} as const;

export const themeSwitchCopy = {
  "zh-CN": {
    label: (current: string) => `切换主题，当前：${current}`,
    hint: (current: string, next: string) => `主题：${current} · 点击切换为${next}`,
  },
  en: {
    label: (current: string) => `Switch theme, current: ${current}`,
    hint: (current: string, next: string) => `Theme: ${current} · click for ${next}`,
  },
} as const;
