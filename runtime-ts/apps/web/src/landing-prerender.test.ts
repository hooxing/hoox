import { expect, it } from "vitest";
import { renderLanding } from "./landing-prerender.js";

it("无需浏览器全局变量即可预渲染中英文首页正文、菜单和已配置页脚链接", () => {
  const zh = renderLanding({
    locale: "zh-CN",
    privacyUrl: "https://hoox.example.org/privacy?a=1&b=2",
  });
  expect(zh).toContain('<main id="main-content">');
  expect(zh).toContain('<h1 id="hero-title">');
  expect(zh).toContain("10 分钟交付");
  expect(zh).toContain("/brand/hoox-horizontal.svg");
  expect(zh).toContain("/landing/admin-agent-detail.webp");
  expect(zh).toContain("<summary>菜单</summary>");
  expect(zh).toContain('href="https://hoox.example.org/privacy?a=1&amp;b=2"');
  expect(zh).not.toContain(">条款<");
  expect(zh).not.toContain("正在检查 Hoox 安装状态");

  const en = renderLanding({
    locale: "en",
    termsUrl: "https://hoox.example.org/terms",
  });
  expect(en).toContain('<h1 id="hero-title">');
  expect(en).toContain("Ship your Agent");
  expect(en).toContain("in 10 minutes.");
  expect(en).toContain("<summary>Menu</summary>");
  expect(en).toContain('href="https://hoox.example.org/terms"');
});
