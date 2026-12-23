// 语言只保存在地址里：示例数据在模块装载时按语言生成，示例后台也不写浏览器存储。
const url = new URL(window.location.href);
const requested = url.searchParams.get("lang");
export const language: "en" | "zh-CN" =
  requested === "en" || requested === "zh-CN"
    ? requested
    : navigator.language.toLowerCase().startsWith("zh")
      ? "zh-CN"
      : "en";

export function languageHref(next: "en" | "zh-CN", href = window.location.href): string {
  const target = new URL(href, window.location.href);
  target.searchParams.set("lang", next);
  return `${target.pathname}${target.search}${target.hash}`;
}

// 应用内跳转会丢掉查询参数；补回语言，刷新和复制链接才能保持一致。
for (const method of ["pushState", "replaceState"] as const) {
  const original = window.history[method].bind(window.history);
  window.history[method] = (state, unused, next) => {
    original(state, unused, next == null ? next : languageHref(language, String(next)));
  };
}
window.history.replaceState(window.history.state, "", window.location.href);
