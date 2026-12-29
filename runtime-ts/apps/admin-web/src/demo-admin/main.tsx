import "./isolate.js";
import "@fontsource-variable/geist";
import "@fontsource-variable/jetbrains-mono";
import "@hoox/ui-theme/user-avatar.css";
import "antd/dist/reset.css";
import "@hoox/ui-theme/theme.css";
import "../styles.css";
import "./demo.css";
import { BrandingProvider } from "@hoox/ui-theme/branding";
import { UiLocaleProvider, useUiLocale } from "@hoox/ui-theme/locale";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { type AdminShowcase, App } from "../app.js";
import { language, languageHref } from "./language.js";
import { sampleNotice } from "./notice.js";
import { tr } from "./text.js";

const base = import.meta.env.BASE_URL;
const homeHref = language === "en" ? "/en/" : "/";
const repository = "https://github.com/hooxing/hoox";

const pages = [
  "/agent-definitions",
  "/playground",
  "/evaluations",
  "/user-app",
  "/integrations",
  "/runs",
  "/run-screening",
  "/models",
  "/sandboxes",
];
const exactPages = ["/operations", "/external-tools/http"];

const showcase: AdminShowcase = {
  available: (pathname) => {
    const path = pathname.replace(/\/+$/u, "");
    return (
      exactPages.includes(path) ||
      pages.some((page) => path === page || path.startsWith(`${page}/`))
    );
  },
  menuTargets: { "/settings": "/sandboxes", "/external-tools": "/external-tools/http" },
  unavailablePage: (
    <p className="sample-unavailable">
      {tr("示例后台没有提供这个页面。", "This page isn’t part of the sample console.")}
    </p>
  ),
  headerActions: (
    <span className="sample-actions">
      <span className="sample-badge">{tr("示例数据", "Sample data")}</span>
      <a href={homeHref}>{tr("返回首页", "Home")}</a>
      <a href={repository} target="_blank" rel="noreferrer">
        GitHub
      </a>
    </span>
  ),
};

// 示例数据按语言在装载时生成，切换语言需要整页重载。
function LanguageReload() {
  const { locale } = useUiLocale();
  useEffect(() => {
    if (locale !== language) window.location.assign(languageHref(locale));
  }, [locale]);
  return null;
}

// 指向本站其他应用的链接（如用户端）会离开示例后台，这里只放行示例后台内部与首页。
document.addEventListener(
  "click",
  (event) => {
    const anchor =
      event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!anchor || anchor.protocol === "blob:") return;
    if (anchor.origin !== window.location.origin) return;
    if (anchor.pathname.startsWith(base) || anchor.getAttribute("href") === homeHref) return;
    event.preventDefault();
    event.stopPropagation();
    sampleNotice(tr("示例后台不包含这个页面。", "This page isn’t part of the sample console."));
  },
  true,
);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <BrandingProvider manageTitle={false}>
        <UiLocaleProvider initialLocale={language}>
          <LanguageReload />
          <App showcase={showcase} />
        </UiLocaleProvider>
      </BrandingProvider>
    </StrictMode>,
  );
}
