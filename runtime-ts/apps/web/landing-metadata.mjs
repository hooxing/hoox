const canonicalSlot = "<!-- hoox:canonical -->";
const openGraphPaths = ["/brand/hoox-open-graph.png", "/brand/hoox-open-graph-en.png"];
const defaultPublicOrigin = "https://hoox.aisay.cc";

export function parseSiteOrigin(value) {
  if (typeof value !== "string") return undefined;
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.href !== `${url.origin}/`) {
    return undefined;
  }
  // 此值会写入 HTML、XML 和 robots；只接受不需要转义的部署域名或 IP。
  return /^https?:\/\/[a-z0-9.:[\]-]+$/iu.test(url.origin) ? url.origin : undefined;
}

export function applySiteOrigin(html, origin, locale = "zh-CN") {
  if (!origin || !html.includes(canonicalSlot)) return html;
  const zhUrl = `${origin}/`;
  const enUrl = `${origin}/en/`;
  const canonical = locale === "en" ? enUrl : zhUrl;
  const headTags = [
    `<link rel="canonical" href="${canonical}" />`,
    `    <link rel="alternate" hreflang="zh-CN" href="${zhUrl}" />`,
    `    <link rel="alternate" hreflang="en" href="${enUrl}" />`,
    `    <link rel="alternate" hreflang="x-default" href="${zhUrl}" />`,
    `    <meta property="og:url" content="${canonical}" />`,
  ].join("\n");
  let result = html.replace(canonicalSlot, headTags);
  for (const imagePath of openGraphPaths) {
    result = result.replaceAll(`content="${imagePath}"`, `content="${origin}${imagePath}"`);
  }
  if (origin !== defaultPublicOrigin) {
    result = result
      .replaceAll(`"${defaultPublicOrigin}/en/"`, `"${enUrl}"`)
      .replaceAll(`"${defaultPublicOrigin}/"`, `"${zhUrl}"`);
  }
  return result;
}

export function renderSitemap(origin, lastmod = new Date().toISOString().slice(0, 10)) {
  if (!origin) {
    return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"></urlset>\n';
  }
  const zhUrl = `${origin}/`;
  const enUrl = `${origin}/en/`;
  const alternates = [
    `<xhtml:link rel="alternate" hreflang="zh-CN" href="${zhUrl}" />`,
    `<xhtml:link rel="alternate" hreflang="en" href="${enUrl}" />`,
    `<xhtml:link rel="alternate" hreflang="x-default" href="${zhUrl}" />`,
  ].join("");
  const lastmodTag = /^\d{4}-\d{2}-\d{2}$/u.test(lastmod) ? `<lastmod>${lastmod}</lastmod>` : "";
  const urls = [zhUrl, enUrl]
    .map((loc) => `<url><loc>${loc}</loc>${lastmodTag}${alternates}</url>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>\n`;
}

export function applyRobotsOrigin(robots, origin) {
  return origin && !/^Sitemap:/mu.test(robots)
    ? `${robots.trimEnd()}\n\nSitemap: ${origin}/sitemap.xml\n`
    : robots;
}
