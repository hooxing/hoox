/**
 * 交付链接自带 Content-Disposition: attachment，用同页链接即可下载。不预开空白窗口：
 * 手机浏览器上它会停留在 about:blank 或被内嵌 WebView 拦截。
 * 跨源时 download 属性被忽略，仍由响应头决定保存。
 */
export async function downloadResolvedUrl(resolveUrl: () => Promise<string>): Promise<void> {
  const anchor = document.createElement("a");
  anchor.href = await resolveUrl();
  anchor.download = "";
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
