import type { Plugin } from "vite";

type PolicyLinks = { privacyUrl?: string; termsUrl?: string };
export function renderLandingBody(locale: "zh-CN" | "en", links?: PolicyLinks): string;
export function landingHtml(options?: { origin?: string; links?: PolicyLinks }): Plugin;
