// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { renderLandingBody } from "../../landing-html.mjs";

afterEach(() => {
  window.localStorage.clear();
  document.body.replaceChildren();
  vi.resetModules();
});

it.each([
  ["zh-CN", "10 分钟交付", "模型服务"],
  ["en", "Ship your agent", "Models"],
] as const)("直接输出 %s 首页正文与站内导航", (locale, heading, previewTitle) => {
  document.body.innerHTML = renderLandingBody(locale, {
    termsUrl: "https://hoox.example.org/terms?ref=home&lang=en",
  });
  expect(document.querySelector("h1 span")?.textContent).toBe(heading);
  expect(document.querySelector("#slot-admin-model")?.getAttribute("data-preview-title")).toBe(
    previewTitle,
  );
  expect(document.querySelector(".hero a[href='/app']")).not.toBeNull();
  expect(document.querySelector("a[href='/admin/']")).not.toBeNull();
  expect(document.querySelector("[data-policy]")?.getAttribute("href")).toBe(
    "https://hoox.example.org/terms?ref=home&lang=en",
  );
  expect(
    document.querySelector(".landing-language [aria-pressed=true]")?.getAttribute("lang"),
  ).toBe(locale);
  expect(document.querySelector("iframe")).toBeNull();
});

it.each([
  ["zh-CN", "「下一步」前往「模型服务」", "在「发布与交付」绑定用户端"],
  ["en", "follow Next step to Models", "In Publish & deliver, connect the user app"],
] as const)("%s 首页说明当前的首次配置与交付路径", (locale, onboarding, delivery) => {
  document.body.innerHTML = renderLandingBody(locale);
  expect(document.body.textContent).toContain(onboarding);
  expect(document.body.textContent).toContain(delivery);
  expect(document.querySelector("#adm")).toBeNull();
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

it("首页沿用产品语言并将手动选择写回同一个键", async () => {
  const storageKey = "hoox.ui-locale";
  localStorage.setItem(storageKey, "en");
  localStorage.setItem("hoox.auth-session.v2", "fixture");
  document.documentElement.lang = "zh-CN";
  document.body.innerHTML = renderLandingBody("zh-CN");
  await import("./locale.js");
  expect(document.documentElement.lang).toBe("en");
  expect(document.querySelector("h1 span")?.textContent).toBe("Ship your agent");

  document.querySelector<HTMLButtonElement>('button[lang="zh-CN"]')?.click();
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(document.querySelector("h1 span")?.textContent).toBe("10 分钟交付");
  expect(localStorage.getItem(storageKey)).toBe("zh-CN");
  expect(localStorage.getItem("hoox.auth-session.v2")).toBe("fixture");
});
