import { useBranding } from "@hoox/ui-theme/branding";
import { useWorkspaceCopy } from "./i18n/copy.js";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { adminEntryHref } from "./site-route.js";

const Workspace = lazy(() => import("./main.js").then((module) => ({ default: module.App })));

export function SiteRoot() {
  const { t } = useWorkspaceCopy();
  const { configuration } = useBranding();
  useLayoutEffect(() => {
    document.title = t("workspaceTitle", configuration.productName);
  }, [configuration.productName, t]);
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void fetch("/api/v1/installation", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("INSTALLATION_UNAVAILABLE");
        const result = (await response.json()) as { data: { initialized: boolean } };
        if (!active) return;
        if (!result.data.initialized) window.location.replace(adminEntryHref("/"));
        else setChecked(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);
  if (failed)
    return (
      <main>
        <p role="alert">{t("installationUnreachable", configuration.productName)}</p>
        <button type="button" onClick={() => window.location.reload()}>
          {t("reconnect")}
        </button>
      </main>
    );
  if (!checked) return <p role="status">{t("checkingInstallation", configuration.productName)}</p>;
  return (
    <Suspense fallback={<p role="status">{t("loadingProduct", configuration.productName)}</p>}>
      <Workspace />
    </Suspense>
  );
}
