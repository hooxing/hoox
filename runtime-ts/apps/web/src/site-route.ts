export const TEAM_JOIN_PATH = "/join";
const TEAM_INVITE_TOKEN_STORAGE_KEY = "hoox.team-invite.token.v1";
const routeId = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u;

function metaContent(name: string): string | undefined {
  return typeof document === "undefined"
    ? undefined
    : document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
}

export function workspaceHomePath(): string {
  return metaContent("hoox-root-mount") === "1" ? "/" : "/app";
}

export function adminEntryHref(path?: string): string {
  const origin = metaContent("hoox-admin-origin");
  return origin ? `${origin}${path ?? "/"}` : `/admin${path ?? "/start"}`;
}

export function publicSiteHref(): string {
  const origin = metaContent("hoox-public-origin");
  return origin ? `${origin}/` : "/";
}

export function readWorkspaceLocation(location: Pick<Location, "pathname" | "search">): {
  readonly threadId: string | undefined;
  readonly teamId: string | undefined;
} {
  const prefix = workspaceHomePath().replace(/\/$/u, "");
  const match = /^\/threads\/([A-Za-z0-9][A-Za-z0-9_-]{2,127})\/?$/u.exec(
    location.pathname.slice(prefix.length),
  );
  const threadId = location.pathname.startsWith(prefix) ? match?.[1] : undefined;
  const team = new URLSearchParams(location.search).get("team");
  const workspaceRoute =
    threadId !== undefined || location.pathname === `${prefix}/` || location.pathname === prefix;
  return { threadId, teamId: workspaceRoute && team && routeId.test(team) ? team : undefined };
}

export function updateWorkspaceLocation(
  threadId: string | undefined,
  teamId: string | undefined,
  mode: "push" | "replace" = "push",
) {
  const home = workspaceHomePath();
  const pathname =
    threadId === undefined
      ? home
      : `${home.replace(/\/$/u, "")}/threads/${encodeURIComponent(threadId)}`;
  const search = teamId === undefined ? "" : `?${new URLSearchParams({ team: teamId })}`;
  if (pathname === window.location.pathname && search === window.location.search) return;
  const href = `${pathname}${search}`;
  if (mode === "replace") window.history.replaceState(null, "", href);
  else window.history.pushState(null, "", href);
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
