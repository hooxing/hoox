export type SiteSurface = "landing" | "workspace";
export type LandingLocale = "zh-CN" | "en";

export const TEAM_JOIN_PATH = "/join";
const TEAM_INVITE_TOKEN_STORAGE_KEY = "hoox.team-invite.token.v1";

function isEnglishLandingPath(pathname: string): boolean {
  return pathname === "/en" || pathname === "/en/" || pathname === "/en/index.html";
}

export function resolveLandingLocale(pathname: string): LandingLocale {
  return isEnglishLandingPath(pathname) ? "en" : "zh-CN";
}

export function resolveSiteSurface(location: Pick<Location, "pathname" | "search">): SiteSurface {
  // 旧登录错误回调仍可能返回根路径，不能被公开首页吞掉。
  if (new URLSearchParams(location.search).has("error")) return "workspace";
  return location.pathname === "/" ||
    location.pathname === "/index.html" ||
    isEnglishLandingPath(location.pathname)
    ? "landing"
    : "workspace";
}

export function isTeamJoinRoute(location: Pick<Location, "pathname">): boolean {
  return location.pathname === TEAM_JOIN_PATH || location.pathname === `${TEAM_JOIN_PATH}/`;
}

export function buildTeamInviteShareUrl(
  token: string,
  origin: string = typeof window !== "undefined" ? window.location.origin : "",
): string {
  return `${origin}${TEAM_JOIN_PATH}#invite=${encodeURIComponent(token)}`;
}

export function parseInviteTokenFromHash(hash: string): string | undefined {
  const normalized = hash.startsWith("#") ? hash.slice(1) : hash;
  if (normalized.length === 0) return undefined;
  const token = new URLSearchParams(normalized).get("invite")?.trim();
  return token && token.length > 0 ? token : undefined;
}

export function readPendingInviteToken(
  storage: Storage | undefined = typeof window !== "undefined" ? window.sessionStorage : undefined,
): string | undefined {
  if (storage === undefined) return undefined;
  try {
    const value = storage.getItem(TEAM_INVITE_TOKEN_STORAGE_KEY)?.trim();
    return value && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function persistPendingInviteToken(
  token: string,
  storage: Storage | undefined = typeof window !== "undefined" ? window.sessionStorage : undefined,
): void {
  if (storage === undefined) return;
  try {
    storage.setItem(TEAM_INVITE_TOKEN_STORAGE_KEY, token);
  } catch {
    // 禁用 sessionStorage 时退化为当前页面内存态，不阻断已登录态确认。
  }
}

export function clearPendingInviteToken(
  storage: Storage | undefined = typeof window !== "undefined" ? window.sessionStorage : undefined,
): void {
  if (storage === undefined) return;
  try {
    storage.removeItem(TEAM_INVITE_TOKEN_STORAGE_KEY);
  } catch {
    // 忽略受限存储清理失败。
  }
}

/**
 * 从 `/join#invite=<token>` 提取邀请令牌并立即清理地址栏片段，
 * 避免令牌滞留在浏览器历史记录、Referer 或 OAuth 回调参数中。
 * 仅在需要登录/OAuth 回调跨页恢复（`persist: true`）时写入同源 sessionStorage；
 * 已登录访问时不落盘并清理旧的暂存令牌。
 */
export function consumeInviteTokenFromWindow(
  win: Window = window,
  options: { readonly persist?: boolean } = {},
): string | undefined {
  const fromHash = parseInviteTokenFromHash(win.location.hash);
  if (fromHash !== undefined) {
    if (options.persist === true) {
      persistPendingInviteToken(fromHash, win.sessionStorage);
    } else {
      clearPendingInviteToken(win.sessionStorage);
    }
    try {
      win.history.replaceState(null, "", TEAM_JOIN_PATH);
    } catch {
      // 某些受限嵌入环境禁止 replaceState 时保持功能可用。
    }
    return fromHash;
  }
  return readPendingInviteToken(win.sessionStorage);
}
