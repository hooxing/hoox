// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiteRoot } from "./site-root.js";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { UiThemeProvider } from "@hoox/ui-theme/theme";
import { BrandingProvider } from "@hoox/ui-theme/branding";

const { render, showHooxAttribution } = vi.hoisted(() => ({
  render: vi.fn(),
  showHooxAttribution: vi.fn(),
}));
vi.mock("@hoox/ui-theme/attribution", () => ({ showHooxAttribution }));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render }) }));
vi.mock("./site-root.js", () => ({ SiteRoot: () => null }));
afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  delete document.documentElement.dataset.surface;
});

describe("Web 入口装配", () => {
  it.each(["/app", "/app/"])("%s 直接装配工作台", async (url) => {
    window.history.replaceState(null, "", url);
    document.body.innerHTML = '<div id="root"></div>';
    await import("./workspace-bootstrap.js");
    expect(showHooxAttribution).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.surface).toBe("workspace");
    const themeRoot = render.mock.calls[0]?.[0];
    expect(themeRoot.type.name).toBe(UiThemeProvider.name);
    expect(themeRoot.props.children.type.name).toBe(BrandingProvider.name);
    expect(themeRoot.props.children.props.children.type.name).toBe(UiLocaleProvider.name);
    expect(themeRoot.props.children.props.children.props.children.type).toBe(SiteRoot);
    expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex, nofollow",
    );
  });
});
