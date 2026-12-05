// 后台只读写自己的会话键；用户端工作台使用独立键，两端登录、过期与登出互不影响。
export const ADMIN_SESSION_STORAGE_KEY = "hoox.admin-session.v1";

type AdminSessionRecord = {
  readonly accessToken: string;
  readonly expiresAt: string;
};

function readSession(
  storage: Pick<Storage, "getItem"> = globalThis.localStorage,
  now: () => number = Date.now,
): { accessToken: string; expiresAt: number } | undefined {
  try {
    const serialized = storage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (serialized === null) return undefined;
    const session = JSON.parse(serialized) as Partial<AdminSessionRecord>;
    if (
      typeof session.accessToken !== "string" ||
      !session.accessToken.startsWith("hoox_session_") ||
      typeof session.expiresAt !== "string"
    ) {
      return undefined;
    }
    const expiresAt = Date.parse(session.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt > now()
      ? { accessToken: session.accessToken, expiresAt }
      : undefined;
  } catch {
    return undefined;
  }
}

export function readAdminAccessToken(
  storage: Pick<Storage, "getItem"> = globalThis.localStorage,
  now: () => number = Date.now,
) {
  return readSession(storage, now)?.accessToken;
}

const sessionChanged = "hoox-admin-session-change";
// 只持久化后台鉴权所需的两个字段；登录响应中的其他字段不写入本地。
export function storeAdminSession(session?: AdminSessionRecord) {
  if (session)
    localStorage.setItem(
      ADMIN_SESSION_STORAGE_KEY,
      JSON.stringify({ accessToken: session.accessToken, expiresAt: session.expiresAt }),
    );
  else localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
  window.dispatchEvent(new Event(sessionChanged));
}

export function subscribeAdminSession(notify: () => void) {
  let timer: number | undefined;
  const refresh = () => {
    window.clearTimeout(timer);
    const session = readSession();
    if (session)
      timer = window.setTimeout(
        refresh,
        Math.min(2_147_483_647, Math.max(1, session.expiresAt - Date.now())),
      );
    notify();
  };
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key === ADMIN_SESSION_STORAGE_KEY) refresh();
  };
  window.addEventListener(sessionChanged, refresh);
  window.addEventListener("storage", storage);
  document.addEventListener("visibilitychange", refresh);
  refresh();
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener(sessionChanged, refresh);
    window.removeEventListener("storage", storage);
    document.removeEventListener("visibilitychange", refresh);
  };
}

export function adminAuthorizationHeader(): string | undefined {
  const accessToken = readAdminAccessToken();
  return accessToken === undefined ? undefined : `Bearer ${accessToken}`;
}
