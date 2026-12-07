import { showHooxAttribution } from "@hoox/ui-theme/attribution";
import { createRoot, hydrateRoot } from "react-dom/client";
import { LandingPage } from "./landing-page.js";
import { resolveLandingLocale, resolveSiteSurface } from "./site-route.js";

if (resolveSiteSurface(window.location) === "workspace") {
  void import("./workspace-bootstrap.js");
} else {
  showHooxAttribution();
  const rootElement = document.getElementById("root");
  if (rootElement !== null) {
    const locale = resolveLandingLocale(window.location.pathname);
    const app = (
      <LandingPage
        locale={locale}
        privacyUrl={rootElement.dataset.privacyUrl}
        termsUrl={rootElement.dataset.termsUrl}
      />
    );
    if (rootElement.hasAttribute("data-prerendered")) hydrateRoot(rootElement, app);
    else createRoot(rootElement).render(app);
  }
}
