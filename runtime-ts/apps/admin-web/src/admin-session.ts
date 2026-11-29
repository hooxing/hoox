const SESSION_STORAGE_KEY = "hoox.auth-session.v2";

type StoredSession = {
  readonly accessToken?: unknown;
  readonly expiresAt?: unknown;
};

function readSession(
  storage: Pick<Storage, "getItem"> = globalThis.localStorage,
  now: () => number = Date.now,
): { accessToken: string; expiresAt: number } | undefined {
  try {
    const serialized = storage.getItem(SESSION_STORAGE_KEY);
    if (serialized === null) return undefined;
    const session = JSON.parse(serialized) as StoredSession;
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
export function storeAdminSession(session?: {
  readonly accessToken: string;
  readonly expiresAt: string;
}) {
  if (session) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  else localStorage.removeItem(SESSION_STORAGE_KEY);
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
    if (event.key === null || event.key === SESSION_STORAGE_KEY) refresh();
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
