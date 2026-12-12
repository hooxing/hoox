import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it.each(["index.html", "en/index.html", "workspace.html"])("%s 保留 Hoox 开源署名", (template) => {
  const html = readFileSync(new URL(`../${template}`, import.meta.url), "utf8");
  expect(html).toMatch(/<meta\s+name="generator"\s+content="Hoox"\s*\/?>/u);
  expect(html).toMatch(/<!--[^<>]*https:\/\/github\.com\/hooxing\/hoox[^<>]*-->/u);
});

it("中英文首页模板包含完整 SEO 元数据、统一主题色和 JSON-LD", () => {
  for (const [template, ogImage, lang] of [
    ["index.html", "/brand/hoox-open-graph.png", "zh-CN"],
    ["en/index.html", "/brand/hoox-open-graph-en.png", "en"],
  ] as const) {
    const html = readFileSync(new URL(`../${template}`, import.meta.url), "utf8");
    expect(html).toContain(`lang="${lang}"`);
    expect(html).toContain('<meta name="theme-color" content="#0B3D2E" />');
    expect(html).toContain(`property="og:image" content="${ogImage}"`);
    expect(html).toContain(`name="twitter:image" content="${ogImage}"`);
    expect(html).toContain('type="application/ld+json"');
    expect(html).toContain('"@type": "SoftwareApplication"');
    expect(html).not.toContain("aggregateRating");
  }
});

it("管理后台模板标记 noindex 避免搜索引擎收录", () => {
  const adminHtml = readFileSync(new URL("../../admin-web/index.html", import.meta.url), "utf8");
  expect(adminHtml).toContain('<meta name="robots" content="noindex, nofollow" />');
});
