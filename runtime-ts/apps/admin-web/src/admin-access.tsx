import { BrandLogo, useBranding } from "@hoox/ui-theme/branding";
import { LanguageSwitch } from "@hoox/ui-theme/locale";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";
import { useAdminTheme } from "./admin-theme.js";
import { AdminApiError } from "./api.js";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import { legacy, useAdminCopy } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { adminBasePath, publicSiteHref } from "./site-route.js";
import { ThemeToggle } from "./theme-toggle.js";

type InstallationStatus = { initialized: boolean; setupTokenRequired: boolean };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { ...init, cache: "no-store" });
  if (!response.ok) {
    const failure: { error?: { code?: string } } | undefined = await response
      .json()
      .catch(() => undefined);
    throw new AdminApiError(
      response.status === 401
        ? legacy("loginInvalid")
        : response.status === 409
          ? legacy("alreadyInitialized")
          : legacy("serviceUnavailable"),
      response.status,
      response.status >= 500,
      failure?.error?.code,
    );
  }
  const payload = (await response.json()) as { data: T };
  return payload.data;
}

// 只在未登录页面挂载：进入后台后主题状态由 App 独自持有。
function AccessSwitch() {
  const theme = useAdminTheme();
  return (
    <LanguageSwitch
      leading={<ThemeToggle preference={theme.preference} onChoose={theme.choose} />}
    />
  );
}

export function AdminAccessGate({ children }: { readonly children: ReactNode }) {
  const { t } = useAdminCopy();
  const { configuration: branding } = useBranding();
  const [status, setStatus] = useState<InstallationStatus>();
  const [authenticated, setAuthenticated] = useState(false);
  const [error, setError] = useAdminNotice("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload 是用户显式重试安装状态请求的触发器。
  useEffect(() => {
    let active = true;
    setError("");
    void (async () => {
      const installation = await request<InstallationStatus>("/v1/installation");
      if (!active) return;
      if (installation.initialized) {
        try {
          const accessToken = readAdminAccessToken();
          if (accessToken !== undefined) {
            await request("/v1/auth/admin-principal", {
              headers: { authorization: `Bearer ${accessToken}` },
            });
            if (active) setAuthenticated(true);
            return;
          }
          storeAdminSession();
        } catch {
          if (active) storeAdminSession();
        }
      }
      if (active) setStatus(installation);
    })().catch(() => {
      if (active) setError(adminNotice("setupServiceUnreachable"));
    });
    return () => {
      active = false;
    };
  }, [reload]);

  useEffect(() => {
    if (!authenticated) document.title = t("adminTitle", branding.productName);
  }, [authenticated, branding.productName, t]);

  if (authenticated) return children;
  if (status === undefined) {
    return (
      <main className="installation-page">
        <section className="installation-card" aria-labelledby="installation-title">
          <div className="installation-topbar installation-topbar--end">
            <AccessSwitch />
          </div>
          <h1 id="installation-title">
            {error ? t("serviceUnreachableTitle") : t("connectingService")}
          </h1>
          {error ? (
            <>
              <p role="alert" className="installation-error">
                {error}
              </p>
              <button type="button" onClick={() => setReload(reload + 1)}>
                {t("reconnect")}
              </button>
            </>
          ) : (
            <p role="status">{t("checkingSetupSession")}</p>
          )}
        </section>
      </main>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    if (!status.initialized && password !== form.get("confirmation")) {
      setError(adminNotice("passwordMismatch"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const session = await request<{ accessToken: string; expiresAt: string }>(
        status.initialized ? "/v1/installation/login" : "/v1/installation/administrator",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(status.setupTokenRequired
              ? { "x-hoox-setup-token": String(form.get("setupToken")) }
              : {}),
          },
          body: JSON.stringify({
            email: String(form.get("email")),
            password,
            ...(!status.initialized ? { displayName: legacy("administrator") } : {}),
          }),
        },
      );
      storeAdminSession(session);
      if (!status.initialized) window.location.assign(`${adminBasePath}models?setup=1`);
      else setAuthenticated(true);
    } catch (reason) {
      setError(errorNotice(reason, adminNotice("actionFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="installation-page">
      <section className="installation-card" aria-labelledby="installation-title">
        <div className="installation-topbar">
          <a className="installation-brand" href={publicSiteHref()}>
            <BrandLogo src={HOOX_APP_ICON_PATH} showName={false} alt="" />
            <span>{branding.productName}</span>
          </a>
          <AccessSwitch />
        </div>
        <p className="installation-eyebrow">
          {status.initialized ? t("adminConsole") : t("setupStep1")}
        </p>
        <h1 id="installation-title">
          {status.initialized ? t("adminSignIn") : t("welcomeTo", branding.productName)}
        </h1>
        <p className="installation-description">
          {status.initialized ? t("signInHint") : t("setupHint")}
        </p>
        <form
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          {status.setupTokenRequired && !status.initialized && (
            <label>
              {t("setupToken")}
              <input name="setupToken" type="password" required autoComplete="off" minLength={32} />
              <small>{t("setupTokenHint")}</small>
            </label>
          )}
          <label>
            {t("adminEmail")}
            <input name="email" type="email" required autoComplete="username" maxLength={254} />
          </label>
          <label>
            {t("password")}
            <input
              name="password"
              type="password"
              required
              minLength={8}
              maxLength={128}
              autoComplete={status.initialized ? "current-password" : "new-password"}
            />
          </label>
          {!status.initialized && (
            <label>
              {t("confirmPassword")}
              <input
                name="confirmation"
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
              />
            </label>
          )}
          {error && (
            <p role="alert" className="installation-error">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy}>
            {busy ? t("processing") : status.initialized ? t("login") : t("createAdminContinue")}
          </button>
        </form>
        {!status.initialized && <p className="installation-note">{t("setupFootnote")}</p>}
      </section>
    </main>
  );
}
