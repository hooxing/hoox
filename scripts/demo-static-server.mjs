import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  applyRobotsOrigin,
  applySiteOrigin,
  parseSiteOrigin,
  renderSitemap,
} from "../runtime-ts/apps/web/landing-metadata.mjs";
import { userAppClosed } from "../runtime-ts/apps/web/user-app-gate.mjs";

const defaultRoot = fileURLToPath(new URL("../runtime-ts/apps/web/dist", import.meta.url));
const root = resolve(process.env.STATIC_ROOT ?? defaultRoot);
const host = process.env.STATIC_LISTEN_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.STATIC_LISTEN_PORT ?? "4173", 10);
const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".mp4", "video/mp4"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".xml", "application/xml; charset=utf-8"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

const apiOrigin = process.argv[2] ?? "http://127.0.0.1:3001";
const index = join(root, "index.html");
const enIndex = join(root, "en", "index.html");
const hasEnLanding = existsSync(enIndex);
const robots = join(root, "robots.txt");
const sitemap = join(root, "sitemap.xml");
const workspace = join(root, "workspace.html");
const hasWorkspace = existsSync(workspace);
// 免登录示例后台是独立静态目录，不受用户端开关限制，且不供搜索引擎收录。
const adminDemo = join(root, "admin-demo");
const adminDemoIndex = join(adminDemo, "index.html");
const hasAdminDemo = existsSync(adminDemoIndex);
const manifest = join(root, "manifest.webmanifest");
const crawlerFiles = new Set(["/robots.txt", "/sitemap.xml"]);

function resolveRequestPath(url, rootMount) {
  const pathname = decodeURIComponent(url.pathname);
  const relative = normalize(pathname).replace(/^[/\\]+/u, "");
  const candidate = resolve(root, relative);
  if (
    candidate !== root &&
    !candidate.startsWith(`${root}/`) &&
    !candidate.startsWith(`${root}\\`)
  ) {
    return undefined;
  }
  if (rootMount) {
    // 深链回退只处理页面。缺失的构建资源必须返回 404，浏览器才能正确报告加载失败。
    if (/^\/(?:assets|brand|licenses)\//u.test(`/${relative}`)) {
      return existsSync(candidate) && statSync(candidate).isFile() ? candidate : undefined;
    }
    if (!hasWorkspace) return !extname(relative) || candidate === index ? index : undefined;
    if (url.pathname === "/workspace.webmanifest") return manifest;
    return /^(?:\/|\/join\/?|\/threads\/[A-Za-z0-9][A-Za-z0-9_-]{2,127}\/?|\/workspace\.html)$/u.test(
      url.pathname,
    )
      ? workspace
      : undefined;
  }
  if (hasAdminDemo && url.pathname.startsWith("/admin-demo/")) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    // 只有页面深链回退到外壳；缺失的构建资源返回 404。
    return extname(relative) || url.pathname.startsWith("/admin-demo/assets/")
      ? undefined
      : adminDemoIndex;
  }
  const isZhLandingPath = url.pathname === "/" || url.pathname === "/index.html";
  const isEnLandingPath =
    hasEnLanding && (url.pathname === "/en/" || url.pathname === "/en/index.html");
  const isLandingPath = isZhLandingPath || isEnLandingPath;
  // /app/* 与 /join（团队邀请确认页）由工作台入口 workspace.html 承载。
  const isWorkspaceRoute =
    url.pathname === "/app" ||
    url.pathname.startsWith("/app/") ||
    url.pathname === "/join" ||
    url.pathname === "/join/" ||
    url.pathname === "/workspace.html";
  if (
    hasWorkspace &&
    (isWorkspaceRoute ||
      (isLandingPath && url.searchParams.has("error")) ||
      (!isLandingPath && candidate === index))
  ) {
    return workspace;
  }
  if (isEnLandingPath) return enIndex;
  if (isZhLandingPath) return index;
  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  if (crawlerFiles.has(pathname)) return undefined;
  // 存在独立工作台外壳时，未知非工作台路径返回真实 404，避免 Soft 404 污染爬虫索引。
  return hasWorkspace ? undefined : index;
}

const server = createServer(async (request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  // 静态服务只信任回环代理覆盖的部署配置头。
  const fromLoopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    request.socket.remoteAddress,
  );
  const rootMount =
    fromLoopback && request.headers["x-hoox-mount"] === (hasWorkspace ? "workspace" : "admin");
  let parsedUrl;
  let path;
  try {
    parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (!rootMount && hasEnLanding && parsedUrl.pathname === "/en") {
      if (hasWorkspace && (await userAppClosed(apiOrigin))) {
        response.writeHead(404, { "Cache-Control": "no-store" }).end();
        return;
      }
      response.writeHead(308, { Location: `/en/${parsedUrl.search}` }).end();
      return;
    }
    if (!rootMount && hasAdminDemo && parsedUrl.pathname === "/admin-demo") {
      response.writeHead(308, { Location: `/admin-demo/${parsedUrl.search}` }).end();
      return;
    }
    path = resolveRequestPath(parsedUrl, rootMount);
  } catch {
    response.writeHead(400).end();
    return;
  }
  if (path === undefined || !existsSync(path)) {
    response.writeHead(404).end();
    return;
  }
  const isGatedEntry = path === index || path === enIndex || path === workspace;
  if (hasWorkspace && isGatedEntry && (await userAppClosed(apiOrigin))) {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }
  const extension = extname(path).toLowerCase();
  const isCrawlerFile = path === robots || path === sitemap;
  const isRootManifest = rootMount && path === manifest;
  // Web 构建为脚本和样式生成 .br 副本；没有副本或客户端不支持时返回原文件。
  const compressed = `${path}.br`;
  const hasCompressed = existsSync(compressed);
  const useCompressed = hasCompressed && /\bbr\b/u.test(request.headers["accept-encoding"] ?? "");
  // Safari 只播放支持 Range 的视频。压缩副本和要改写的页面不支持分段。
  const size = extension === ".mp4" ? statSync(path).size : undefined;
  const range = size === undefined ? undefined : parseRange(request.headers.range, size);
  if (range === null) {
    response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return;
  }
  // 只有不带参数的公开首页允许 Cloudflare 短时缓存，浏览器仍每次确认；需要在 Cloudflare 加缓存规则才生效。
  // 发版后旧版的脚本和样式立即 404，所以期限要短，也不加 stale-while-revalidate。
  const isPublicLanding =
    hasWorkspace && !rootMount && !parsedUrl.search && (path === index || path === enIndex);
  response.writeHead(range ? 206 : 200, {
    ...(isPublicLanding && { "Cloudflare-CDN-Cache-Control": "max-age=60" }),
    "Cache-Control":
      extension === ".html" || isCrawlerFile || isRootManifest
        ? "no-cache"
        : "public, max-age=31536000, immutable",
    "Content-Type": mimeTypes.get(extension) ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    ...(path.startsWith(`${adminDemo}${sep}`) && { "X-Robots-Tag": "noindex, nofollow" }),
    ...(size !== undefined && {
      "Accept-Ranges": "bytes",
      "Content-Length": range ? range.end - range.start + 1 : size,
    }),
    ...(range && { "Content-Range": `bytes ${range.start}-${range.end}/${size}` }),
    ...(hasCompressed && { Vary: "Accept-Encoding" }),
    ...(useCompressed && { "Content-Encoding": "br" }),
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  const origin = fromLoopback && parseSiteOrigin(request.headers["x-hoox-public-origin"]);
  const userOrigin = fromLoopback && parseSiteOrigin(request.headers["x-hoox-user-origin"]);
  const adminOrigin = fromLoopback && parseSiteOrigin(request.headers["x-hoox-admin-origin"]);
  if (
    hasWorkspace &&
    (path === index || path === enIndex) &&
    (origin || userOrigin || adminOrigin)
  ) {
    const locale = path === enIndex ? "en" : "zh-CN";
    let html = applySiteOrigin(readFileSync(path, "utf8"), origin, locale);
    if (userOrigin) html = html.replaceAll('href="/app"', `href="${userOrigin}/"`);
    if (adminOrigin) html = html.replaceAll('href="/admin/"', `href="${adminOrigin}/"`);
    response.end(html);
    return;
  }
  if (path === workspace || (!hasWorkspace && path === index)) {
    let html = readFileSync(path, "utf8");
    if (origin && (rootMount || !hasWorkspace))
      html = injectMeta(html, "hoox-public-origin", origin);
    if (path === workspace && adminOrigin)
      html = injectMeta(html, "hoox-admin-origin", adminOrigin);
    if (!hasWorkspace && userOrigin) html = injectMeta(html, "hoox-user-origin", userOrigin);
    if (rootMount) {
      html = injectMeta(html, "hoox-root-mount", "1");
      // Vite 的分包依赖使用相对 URL，只有 HTML 中的首批资源要切换前缀。
      html = hasWorkspace
        ? html.replace('href="/manifest.webmanifest"', 'href="/workspace.webmanifest"')
        : html.replace(/\b(href|src)="\/admin\//gu, '$1="/');
    }
    response.end(html);
    return;
  }
  if (isRootManifest) {
    response.end(JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), start_url: "/" }));
    return;
  }
  if (origin) {
    if (path === robots) {
      response.end(applyRobotsOrigin(readFileSync(path, "utf8"), origin));
      return;
    }
    if (path === sitemap) {
      const content = readFileSync(path, "utf8");
      response.end(content.includes("<loc>") ? content : renderSitemap(origin));
      return;
    }
  }
  // 浏览器会中途断开视频请求，断开时关闭文件，不算错误
  pipeline(createReadStream(useCompressed ? compressed : path, range), response, () => undefined);
});

/** 单段 Range。没有、多段或写法不对时按完整文件返回（undefined）；超出文件时返回 null。 */
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (match[1] && match[2] && Number(match[2]) < start) return undefined;
  return start < size ? { start, end } : null;
}

function injectMeta(html, name, content) {
  return html.replace(`name="${name}" content=""`, `name="${name}" content="${content}"`);
}

server.listen(port, host, () => {
  console.info(`Hoox Demo Web 已监听 ${host}:${server.address().port}`);
});
