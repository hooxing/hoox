import "@fontsource-variable/geist";
import "@fontsource-variable/jetbrains-mono";
import { showHooxAttribution } from "@hoox/ui-theme/attribution";
import { BrandingFooter, BrandingProvider } from "@hoox/ui-theme/branding";
import "antd/dist/reset.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AdminAccessGate } from "./admin-access.js";
import { applyAdminThemeMode, readAdminThemeMode } from "./admin-theme.js";
import { App } from "./app.js";
import "./styles/index.css";

showHooxAttribution();
applyAdminThemeMode(readAdminThemeMode());

const rootElement = document.getElementById("root");
if (rootElement !== null) {
  createRoot(rootElement).render(
    <StrictMode>
      <BrandingProvider>
        <AdminAccessGate>
          <App />
        </AdminAccessGate>
        <BrandingFooter />
      </BrandingProvider>
    </StrictMode>,
  );
}
