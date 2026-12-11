import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { legacy, useAdminCopy } from "./i18n/copy.js";
import { AdminApiError } from "./api.js";
import { LanguageSwitch } from "@hoox/ui-theme/locale";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import { useBranding, BrandLogo } from "@hoox/ui-theme/branding";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";

type InstallationStatus = { initialized: boolean; setupTokenRequired: boolean };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { ...init, cache: "no-store" });
  if (!response.ok) {
    const failure: { error?: { code?: string } } | undefined = await response
      .json()
      .catch(() => undefined);
    throw new AdminApiError(
      response.status === 401
        ? legacy("theMailboxPasswordOrInstallation")
        : response.status === 409
          ? legacy("thisExampleHasBeenInitialized")
          : legacy("theServiceIsNotAvailable"),
      response.status,
      response.status >= 500,
      failure?.error?.code,
    );
  }
  const payload = (await response.json()) as { data: T };
  return payload.data;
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
      if (active) setError(adminNotice("somethingWentWrongPleaseTry3"));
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
          <LanguageSwitch />
          <h1 id="installation-title">
            {error ? t("couldNotConnectService") : t("connectingServices")}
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
            <p role="status">{t("checkingInstallationStatusAndAdministrator")}</p>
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
      setError(adminNotice("thePasswordEnteredTwiceIs"));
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
      if (!status.initialized) window.location.assign(`${import.meta.env.BASE_URL}models?setup=1`);
      else setAuthenticated(true);
    } catch (reason) {
      setError(errorNotice(reason, adminNotice("operationFailedPleaseTryAgain")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="installation-page">
      <section className="installation-card" aria-labelledby="installation-title">
        <LanguageSwitch />
        <a
          className="installation-brand"
          href={
            import.meta.env.BASE_URL && import.meta.env.BASE_URL !== "/"
              ? import.meta.env.BASE_URL
              : "/admin/"
          }
        >
          <BrandLogo src={HOOX_APP_ICON_PATH} showName={false} alt="" />
          <span>{branding.productName}</span>
        </a>
        <p className="installation-eyebrow">
          {status.initialized ? t("adminConsole") : t("initialInitialization")}
        </p>
        <h1 id="installation-title">
          {status.initialized ? t("administratorLogin") : t("welcomeTo", branding.productName)}
        </h1>
        <p className="installation-description">
          {status.initialized
            ? t("loginUsingAdministratorMailboxAnd")
            : t("theAdministratorAccountIsCreated")}
        </p>
        <form
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          {status.setupTokenRequired && !status.initialized && (
            <label>
              {t("installingTokens")}
              <input name="setupToken" type="password" required autoComplete="off" minLength={32} />
              <small>{t("fillOutInstalalationSetupToken")}</small>
            </label>
          )}
          <label>
            {t("mailboxForAdministrators")}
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
            {busy ? t("processing") : status.initialized ? t("login") : t("createAdminAndContinue")}
          </button>
        </form>
        {!status.initialized && <p className="installation-note">{t("accountsAreSavedInThe")}</p>}
      </section>
    </main>
  );
}
