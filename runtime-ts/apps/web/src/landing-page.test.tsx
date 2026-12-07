// @vitest-environment jsdom
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Artifact } from "./api.js";
import { LandingPage } from "./landing-page.js";
import { renderLanding } from "./landing-prerender.js";
import { resolveLandingLocale, resolveSiteSurface } from "./site-route.js";
import { InlineArtifactDelivery } from "./workspace-view.js";

const sampleArtifacts: readonly Artifact[] = [
  {
    id: "public-book-html",
    name: "国富论-思维导图.html",
    mediaType: "text/html",
    status: "published",
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
  },
  {
    id: "public-book-md",
    name: "国富论-思维导图.md",
    mediaType: "text/markdown",
    status: "published",
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
  },
];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("正式产品首页（中英双语）", () => {
  it("中文首页使用矢量 Logo、真实后台 WebP 截图与无注册墙主 CTA，且不发起 API 请求", async () => {
    const fetch = vi.fn(() => {
      throw new Error("首页不得访问运行 API");
    });
    vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<LandingPage locale="zh-CN" />));
    expect(fetch).not.toHaveBeenCalled();
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toContain("10 分钟交付");
    expect(container.querySelector("h1")?.textContent).toContain("你的 Agent。");

    const logos = [...container.querySelectorAll<HTMLImageElement>('img[alt="Hoox"]')];
    expect(logos.length).toBe(2);
    for (const logo of logos) {
      expect(logo.getAttribute("src")).toBe("/brand/hoox-horizontal.svg");
    }

    const heroShot = container.querySelector<HTMLImageElement>(".lp-stage img");
    expect(heroShot?.getAttribute("src")).toBe("/landing/admin-agent-detail.webp");

    const primaryCta = container.querySelector<HTMLAnchorElement>(
      ".lp-hero-actions .lp-btn-primary",
    );
    expect(primaryCta?.getAttribute("href")).toBe("#quickstart");
    expect(container.textContent).toContain("10 分钟快速上手");
    expect(container.textContent).toContain("在 GitHub 查看");
    expect(container.textContent).toContain("需邮箱注册");
    expect(container.textContent).toContain("HTTP 工具在后台当前仅支持导入预览");
    expect(container.textContent).toContain("Skills 不扩张工具或权限");
    expect(container.textContent).toContain("0.x 早期开发阶段");
    expect(container.textContent).toContain("生产就绪说明");
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).not.toMatch(
      /DESIGN STUDY|设计切换|申请内测|虚构样例|demo@|HooxDemo|已生产就绪|生产可用|可直接上线/u,
    );

    const langLink = container.querySelector<HTMLAnchorElement>(".lp-lang-btn");
    expect(langLink?.getAttribute("href")).toBe("/en/");
    expect(langLink?.getAttribute("hreflang")).toBe("en");
  });

  it("英文首页呈现匹配口号、5 步快速上手与中文切换入口", async () => {
    await act(async () => root.render(<LandingPage locale="en" />));
    expect(container.querySelector("h1")?.textContent).toContain("Ship your Agent");
    expect(container.querySelector("h1")?.textContent).toContain("in 10 minutes.");
    expect(container.textContent).toContain("1. Boot");
    expect(container.textContent).toContain("2. Connect a Model");
    expect(container.textContent).toContain("3. Create an Agent");
    expect(container.textContent).toContain("4. Publish");
    expect(container.textContent).toContain("5. Ship via Web App or API");

    const langLink = container.querySelector<HTMLAnchorElement>(".lp-lang-btn");
    expect(langLink?.getAttribute("href")).toBe("/");
    expect(langLink?.getAttribute("hreflang")).toBe("zh-CN");
  });

  it("所有开源外链安全合规，锚点均有目标，且不包含任何 /admin 后台链接", async () => {
    await act(async () => root.render(<LandingPage locale="zh-CN" />));
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.some((link) => link.pathname.startsWith("/admin"))).toBe(false);
    expect(container.textContent).not.toContain("进入管理后台");
    expect(links.filter((link) => link.pathname === "/app").length).toBeGreaterThanOrEqual(3);

    const external = links.filter((link) => link.target === "_blank");
    expect(external.length).toBeGreaterThan(8);
    for (const link of external) {
      expect(link.href).toMatch(/^https:\/\/github\.com\/hooxing\/hoox(?:\/|#|$)/u);
      expect(link.rel).toBe("noopener noreferrer");
    }
    for (const link of links.filter((link) => link.getAttribute("href")?.startsWith("#"))) {
      expect(container.querySelector(link.getAttribute("href") ?? "")).not.toBeNull();
    }
  });

  it.each(["zh-CN", "en"] as const)(
    "在保留预渲染节点的情况下水合 %s 首页，无水合警告且不请求接口",
    async (locale) => {
      await act(async () => root.unmount());
      const links = { locale, privacyUrl: "https://hoox.example.org/privacy?a=1&b=2" };
      container.innerHTML = renderLanding(links);
      const heading = container.querySelector("h1");
      const onRecoverableError = vi.fn();
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await act(async () => {
        root = hydrateRoot(container, <LandingPage {...links} />, { onRecoverableError });
      });
      expect(container.querySelector("h1")).toBe(heading);
      expect(fetch).not.toHaveBeenCalled();
      expect(onRecoverableError).not.toHaveBeenCalled();
    },
  );

  it("Hero Tab、后台实机截图切换、交付演示与执行模式切换全部正常工作", async () => {
    await act(async () => root.render(<LandingPage locale="zh-CN" />));

    // Hero 3-Tab 切换
    const embedTab = [...container.querySelectorAll<HTMLButtonElement>(".lp-stage-tab")].find(
      (btn) => btn.textContent?.includes("嵌入网站"),
    );
    await act(async () => embedTab?.click());
    expect(container.textContent).toContain("ChatWidget");
    expect(container.textContent).toContain("浏览器不得持有 API Key");

    // 02 后台真实截图切换
    const evalStep = [...container.querySelectorAll<HTMLButtonElement>(".lp-step-btn")].find(
      (btn) => btn.textContent?.includes("独立评测集"),
    );
    await act(async () => evalStep?.click());
    const platShot = container.querySelector<HTMLImageElement>(".lp-preview-shot");
    expect(platShot?.getAttribute("src")).toBe("/landing/admin-eval-matrix.webp");

    // 04 案例切换与静态预览弹窗
    const bookTab = [...container.querySelectorAll<HTMLButtonElement>("#demo-case button")].find(
      (btn) => btn.textContent?.includes("国富论.epub"),
    );
    await act(async () => bookTab?.click());
    expect(container.textContent).toContain("国富论-思维导图.html");
    const previewBtn = container.querySelector<HTMLButtonElement>(".lp-artifact-btn");
    await act(async () => previewBtn?.click());
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    const closeBtn = container.querySelector<HTMLButtonElement>('[role="dialog"] .lp-ctrl-btn');
    await act(async () => closeBtn?.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // 05 默认 native，可切 PTC；pause 可切 kill；供应商可切腾讯云 AGS
    expect(container.querySelector(".lp-exec-grid")?.getAttribute("data-mode")).toBe("native");
    const ptcBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[aria-label="工具调用模式演示"] button'),
    ].find((btn) => btn.textContent?.includes("PTC"));
    await act(async () => ptcBtn?.click());
    expect(container.querySelector(".lp-exec-grid")?.getAttribute("data-mode")).toBe("ptc");
    expect(container.textContent).toContain("32 MiB guest heap");

    const killBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[aria-label="沙箱空闲策略演示"] button'),
    ].find((btn) => btn.textContent?.includes("任务后销毁"));
    await act(async () => killBtn?.click());
    expect(container.textContent).toContain("kill（任务后销毁）");

    const agsBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[aria-label="沙箱供应商接入演示"] button'),
    ].find((btn) => btn.textContent?.includes("腾讯云 AGS"));
    await act(async () => agsBtn?.click());
    expect(container.textContent).toContain("接入示意：腾讯云 AGS");
  });

  it("页脚链接指向维护入口，隐私和条款分别按配置显示", async () => {
    await act(async () => root.render(<LandingPage locale="zh-CN" />));
    const footerLinks = () =>
      Object.fromEntries(
        [...container.querySelectorAll("footer nav a")].map((link) => [
          link.textContent,
          link.getAttribute("href"),
        ]),
      );
    expect(footerLinks()).toMatchObject({
      English: "/en/",
      文档: "https://github.com/hooxing/hoox/blob/main/docs/README.md",
      变更记录: "https://github.com/hooxing/hoox/blob/main/CHANGELOG.md",
      GitHub: "https://github.com/hooxing/hoox",
      Issue: "https://github.com/hooxing/hoox/issues",
    });
    expect(footerLinks()).not.toHaveProperty("隐私");
    expect(footerLinks()).not.toHaveProperty("条款");
    await act(async () =>
      root.render(<LandingPage locale="zh-CN" privacyUrl="https://hoox.example.org/privacy" />),
    );
    expect(footerLinks()).toHaveProperty("隐私", "https://hoox.example.org/privacy");
    await act(async () =>
      root.render(<LandingPage locale="en" termsUrl="https://hoox.example.org/terms" />),
    );
    expect(footerLinks()).toHaveProperty("Terms", "https://hoox.example.org/terms");
    expect(footerLinks()).toHaveProperty("简体中文", "/");
  });

  it("工作台只读与可交互交付卡片行为保持不变", async () => {
    const onDownload = vi.fn();
    const onPreview = vi.fn();
    await act(async () =>
      root.render(
        <InlineArtifactDelivery
          artifacts={sampleArtifacts}
          readOnly
          onPreview={onPreview}
          onDownload={onDownload}
        />,
      ),
    );
    expect(container.querySelectorAll("button")).toHaveLength(0);
    await act(async () =>
      root.render(
        <InlineArtifactDelivery
          artifacts={sampleArtifacts}
          onPreview={onPreview}
          onDownload={onDownload}
        />,
      ),
    );
    const download = container.querySelector<HTMLButtonElement>(
      '[aria-label="下载 国富论-思维导图.md"]',
    );
    expect(download).not.toBeNull();
    await act(async () => download?.click());
    expect(onDownload).toHaveBeenCalledWith("public-book-md");
  });
});

describe("公开首页与工作台入口边界", () => {
  it.each(["/", "/index.html", "/en", "/en/", "/en/index.html"])(
    "%s 默认展示首页，不因普通参数触发身份请求",
    (pathname) => {
      expect(resolveSiteSurface({ pathname, search: "" })).toBe("landing");
      expect(resolveSiteSurface({ pathname, search: "?utm_source=github" })).toBe("landing");
    },
  );
  it("按路径准确解析中英文首页语言", () => {
    expect(resolveLandingLocale("/")).toBe("zh-CN");
    expect(resolveLandingLocale("/index.html")).toBe("zh-CN");
    expect(resolveLandingLocale("/en")).toBe("en");
    expect(resolveLandingLocale("/en/")).toBe("en");
    expect(resolveLandingLocale("/en/index.html")).toBe("en");
  });
  it.each(["/app", "/app/", "/existing-path"])("%s 保留工作台 SPA 入口", (pathname) => {
    expect(resolveSiteSurface({ pathname, search: "" })).toBe("workspace");
  });
  it("旧根路径的 OAuth 错误回调继续进入身份界面", () => {
    expect(resolveSiteSurface({ pathname: "/", search: "?error=access_denied" })).toBe("workspace");
    expect(resolveSiteSurface({ pathname: "/en/", search: "?error=access_denied" })).toBe(
      "workspace",
    );
  });
});
