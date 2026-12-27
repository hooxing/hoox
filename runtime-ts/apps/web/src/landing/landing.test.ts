// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { renderLandingBody } from "../../landing-html.mjs";

afterEach(() => {
  window.localStorage.clear();
  document.body.replaceChildren();
  vi.resetModules();
});

it.each([
  ["zh-CN", "通用型、更好评测、", "创建 Agent"],
  ["en", "A general-purpose cloud agent platform", "Create an agent"],
] as const)("直接输出 %s 首页正文与站内导航", (locale, heading, firstSection) => {
  document.body.innerHTML = renderLandingBody(locale, {
    termsUrl: "https://hoox.example.org/terms?ref=home&lang=en",
  });
  expect(document.querySelector("h1 span")?.textContent).toBe(heading);
  expect(document.querySelector("#create h2")?.textContent).toBe(firstSection);
  const install = document.querySelector("#publish .small")?.textContent;
  expect(install).toContain("npm install @hooxing/sdk@0.2.0 @hooxing/chat-ui@0.1.8");
  expect(install).toContain(
    locale === "en" ? "Keep your API key on the backend." : "API Key 只放在后端。",
  );
  expect(
    [...document.querySelectorAll(".hero .btns a")].map((link) => link.getAttribute("href")),
  ).toEqual(["https://github.com/hooxing/hoox", "/admin-demo/", "/app"]);
  expect(document.querySelector("[data-policy]")?.getAttribute("href")).toBe(
    "https://hoox.example.org/terms?ref=home&lang=en",
  );
  expect(
    document.querySelector(".landing-language [aria-checked=true]")?.getAttribute("lang"),
  ).toBe(locale);
  expect(document.querySelector("iframe")).toBeNull();
});

it.each(["zh-CN", "en"] as const)("%s 首页按顺序介绍五个部分", (locale) => {
  document.body.innerHTML = renderLandingBody(locale);
  expect([...document.querySelectorAll("main > .ch")].map((section) => section.id)).toEqual([
    "create",
    "evaluate",
    "publish",
    "iterate",
    "run",
  ]);
  expect(document.body.textContent).toContain("hoox user-screening results");
  expect(document.body.textContent).not.toMatch(/10 分钟|10 minutes/u);
});

it.each(["zh-CN", "en"] as const)("%s 页首与页尾的链接顺序一致且带图标", (locale) => {
  document.body.innerHTML = renderLandingBody(locale);
  const links = (selector: string) =>
    [
      ...document.querySelectorAll<HTMLAnchorElement>(
        `${selector} a[href^="https://github.com/hooxing/hoox"]`,
      ),
    ]
      .filter((link) => link.querySelector("svg.ico"))
      .map((link) => link.querySelector("use")?.getAttribute("href"));
  expect(links("header nav")).toEqual(["#ico-doc", "#ico-gh"]);
  expect(links("footer nav")).toEqual(["#ico-doc", "#ico-gh"]);
});

it("移动端顶栏保留文档入口，不隐藏 /docs 链接", () => {
  const cssPath = [
    resolve(process.cwd(), "src/landing/page.css"),
    resolve(process.cwd(), "runtime-ts/apps/web/src/landing/page.css"),
  ].find((candidate) => existsSync(candidate));
  if (!cssPath) throw new Error("未找到 landing/page.css");
  const css = readFileSync(cssPath, "utf8");
  expect(css).not.toMatch(/header\s+nav\s+a\[href\$="\/docs"\]\s*\{[^}]*display\s*:\s*none/u);
});

it("首页沿用产品语言并将手动选择写回同一个键", async () => {
  const storageKey = "hoox.ui-locale";
  localStorage.setItem(storageKey, "en");
  localStorage.setItem("hoox.auth-session.v2", "fixture");
  document.documentElement.lang = "zh-CN";
  document.body.innerHTML = renderLandingBody("zh-CN");
  await import("./locale.js");
  expect(document.documentElement.lang).toBe("en");
  expect(document.querySelector("h1 span")?.textContent).toBe(
    "A general-purpose cloud agent platform",
  );

  document.querySelector<HTMLButtonElement>('button[lang="zh-CN"]')?.click();
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(document.querySelector("h1 span")?.textContent).toBe("通用型、更好评测、");
  expect(localStorage.getItem(storageKey)).toBe("zh-CN");
  expect(localStorage.getItem("hoox.auth-session.v2")).toBe("fixture");
});
