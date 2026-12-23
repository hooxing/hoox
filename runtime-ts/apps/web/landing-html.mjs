import { readFileSync } from "node:fs";
import { join } from "node:path";
import copy from "./src/landing/copy.json" with { type: "json" };
import { applySiteOrigin } from "./landing-metadata.mjs";

const bodySlot = "<!-- hoox:landing -->";

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderLandingBody(locale, { privacyUrl, termsUrl } = {}) {
  const body = readFileSync(join(import.meta.dirname, "src/landing/body.html"), "utf8");
  const markup =
    locale === "en"
      ? body.replace(/(<[^>]+>)|([^<]+)/gu, (_match, tag, content) => {
          if (tag) {
            return tag
              .replace(
                /(aria-label|data-preview-title|title|alt)="([^"]+)"/gu,
                (_attr, name, value) => `${name}="${escapeHtml(copy[value] ?? value)}"`,
              )
              .replace(
                'lang="zh-CN" title="中文" aria-pressed="true"',
                'lang="zh-CN" title="中文" aria-pressed="false"',
              )
              .replace(
                'lang="en" title="English" aria-pressed="false"',
                'lang="en" title="English" aria-pressed="true"',
              );
          }
          const key = content.trim().replace(/\s+/gu, " ");
          return Object.hasOwn(copy, key)
            ? content.replace(content.trim(), () => escapeHtml(copy[key]))
            : content;
        })
      : body;
  return markup.replace("<!-- hoox:policies -->", () =>
    [
      [privacyUrl, locale === "en" ? "Privacy" : "隐私"],
      [termsUrl, locale === "en" ? "Terms" : "条款"],
    ]
      .filter(([url]) => url)
      .map(([url, label]) => `<a data-policy href="${escapeHtml(url)}">${label}</a>`)
      .join(""),
  );
}

export function landingHtml({ origin, links } = {}) {
  return {
    name: "hoox-landing-html",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        if (!html.includes(bodySlot)) return;
        const locale = html.includes('lang="en" data-surface="landing"') ? "en" : "zh-CN";
        return applySiteOrigin(html, origin, locale).replace(bodySlot, () =>
          renderLandingBody(locale, links),
        );
      },
    },
  };
}
