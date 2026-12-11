import "@fontsource-variable/geist";
import "@fontsource-variable/jetbrains-mono";
import { showHooxAttribution } from "@hoox/ui-theme/attribution";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { useAdminCopy } from "./i18n/copy.js";
import { BrandingFooter, BrandingProvider } from "@hoox/ui-theme/branding";
import "@hoox/ui-theme/user-avatar.css";
import "antd/dist/reset.css";
import "@hoox/ui-theme/theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AdminAccessGate } from "./admin-access.js";
import { App } from "./app.js";
import "./styles.css";

function AdminFooter() {
  const { t } = useAdminCopy();
  return <BrandingFooter label={t("platformLinks")} />;
}

showHooxAttribution();

const rootElement = document.getElementById("root");
if (rootElement !== null) {
  createRoot(rootElement).render(
    <StrictMode>
      <BrandingProvider manageTitle={false}>
        <UiLocaleProvider>
          <AdminAccessGate>
            <App />
          </AdminAccessGate>
          <AdminFooter />
        </UiLocaleProvider>
      </BrandingProvider>
    </StrictMode>,
  );
}
