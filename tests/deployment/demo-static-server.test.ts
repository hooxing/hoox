import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { renderLandingBody } from "../../runtime-ts/apps/web/landing-html.mjs";

async function withStaticServer(
  files: Record<string, string | Uint8Array>,
  test: (url: string) => Promise<void>,
  apiOrigin = "http://127.0.0.1:1",
) {
  const root = await mkdtemp(join(tmpdir(), "hoox-static-test-"));
  await Promise.all(
    Object.entries(files).map(async ([name, contents]) => {
      const fullPath = join(root, name);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, contents);
    }),
  );
  const child = spawn(process.execPath, ["scripts/demo-static-server.mjs", apiOrigin], {
    env: {
      ...process.env,
      STATIC_ROOT: root,
      STATIC_LISTEN_HOST: "127.0.0.1",
      STATIC_LISTEN_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const port = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("静态服务器启动超时")), 5000);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("静态服务器提前退出"));
      });
      child.stdout.on("data", (chunk: Buffer) => {
        const match = /127\.0\.0\.1:(\d+)/u.exec(chunk.toString());
        if (match?.[1]) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });
    await test(`http://127.0.0.1:${port}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}

it("Demo 静态入口以可执行模块类型提供 PDF Worker，保留旧 SPA 回退", async () => {
  const module = 'export const worker = "pdf";';
  await withStaticServer(
    {
      "index.html": "<!doctype html><title>Hoox</title>",
      "pdf.worker.mjs": module,
      "manifest.webmanifest": '{"name":"Hoox"}',
    },
    async (origin) => {
      const url = `${origin}/pdf.worker.mjs`;
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe(module);

      const manifest = await fetch(`${origin}/manifest.webmanifest`);
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");

      for (const path of ["/", "/app", "/app/", "/?error=access_denied"]) {
        const page = await fetch(`${origin}${path}`);
        expect(page.status).toBe(200);
        expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(page.headers.get("cache-control")).toBe("no-cache");
        expect(await page.text()).toContain("<title>Hoox</title>");
      }
      const head = await fetch(url, { method: "HEAD" });
      expect(head.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(await head.text()).toBe("");
      for (const path of ["/robots.txt", "/sitemap.xml"]) {
        expect((await fetch(`${origin}${path}`)).status).toBe(404);
      }
    },
  );
});

it("Demo 静态入口按请求编码发送带哈希资源的 Brotli 副本，并长期缓存", async () => {
  const model = "glTF".repeat(200);
  await withStaticServer(
    {
      "index.html": "<!doctype html><title>Hoox</title>",
      "assets/page-abc.js": model,
      "assets/page-abc.js.br": brotliCompressSync(model),
      "assets/still-abc.webp": "webp",
    },
    async (origin) => {
      const url = `${origin}/assets/page-abc.js`;
      const compressed = await fetch(url, { headers: { "accept-encoding": "gzip, br" } });
      expect(compressed.headers.get("content-encoding")).toBe("br");
      expect(compressed.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(compressed.headers.get("vary")).toBe("Accept-Encoding");
      expect(compressed.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await compressed.text()).toBe(model);

      const plain = await fetch(url, { headers: { "accept-encoding": "gzip" } });
      expect(plain.headers.get("content-encoding")).toBeNull();
      expect(plain.headers.get("vary")).toBe("Accept-Encoding");
      expect(await plain.text()).toBe(model);

      const image = await fetch(`${origin}/assets/still-abc.webp`);
      expect(image.headers.get("vary")).toBeNull();
      expect(image.headers.get("content-encoding")).toBeNull();
    },
  );
});

it("Demo 静态入口按 Range 分段发送视频", async () => {
  await withStaticServer(
    { "index.html": "<!doctype html><title>Hoox</title>", "assets/film-abc.mp4": "0123456789" },
    async (origin) => {
      const get = (range?: string, method = "GET") =>
        fetch(`${origin}/assets/film-abc.mp4`, { method, ...(range && { headers: { range } }) });
      const full = await get();
      expect(full.status).toBe(200);
      expect(full.headers.get("content-type")).toBe("video/mp4");
      expect(full.headers.get("accept-ranges")).toBe("bytes");
      expect(full.headers.get("content-length")).toBe("10");
      expect(await full.text()).toBe("0123456789");
      for (const [range, contentRange, body] of [
        ["bytes=0-1", "bytes 0-1/10", "01"],
        ["bytes=4-", "bytes 4-9/10", "456789"],
        ["bytes=8-99", "bytes 8-9/10", "89"],
        ["bytes=-3", "bytes 7-9/10", "789"],
      ] as const) {
        const part = await get(range);
        expect(part.status).toBe(206);
        expect(part.headers.get("content-range")).toBe(contentRange);
        expect(part.headers.get("content-length")).toBe(String(body.length));
        expect(part.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
        expect(await part.text()).toBe(body);
      }
      const head = await get("bytes=0-1", "HEAD");
      expect(head.status).toBe(206);
      expect(await head.text()).toBe("");
      const beyond = await get("bytes=10-");
      expect(beyond.status).toBe(416);
      expect(beyond.headers.get("content-range")).toBe("bytes */10");
      // 多段或写法不对的 Range 按完整文件返回
      for (const range of ["bytes=0-1,4-5", "bytes=5-2", "lines=1-2"])
        expect((await get(range)).status).toBe(200);
    },
  );
});

it("Demo 爬虫文件支持中英文首页 hreflang、绝对 OG/Twitter 图与真实 404", async () => {
  const [landing, landingEn, workspace, robots, nginx] = await Promise.all([
    readFile("runtime-ts/apps/web/index.html", "utf8"),
    readFile("runtime-ts/apps/web/en/index.html", "utf8"),
    readFile("runtime-ts/apps/web/workspace.html", "utf8"),
    readFile("runtime-ts/apps/web/robots.txt", "utf8"),
    readFile("deploy/demo/nginx-https.conf.template", "utf8"),
  ]);
  expect(nginx).toContain("proxy_set_header X-Hoox-Public-Origin https://@@DOMAIN@@;");
  await withStaticServer(
    {
      "index.html": landing,
      "en/index.html": landingEn,
      "workspace.html": workspace,
      "robots.txt": robots,
      "sitemap.xml": '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
    },
    async (origin) => {
      const publicOrigin = "https://hoox.example.org";
      const headers = { "x-hoox-public-origin": publicOrigin };

      const homepage = await (await fetch(`${origin}/?utm_source=github`, { headers })).text();
      expect(homepage).toContain(`<link rel="canonical" href="${publicOrigin}/"`);
      expect(homepage).toContain(
        `<link rel="alternate" hreflang="zh-CN" href="${publicOrigin}/" />`,
      );
      expect(homepage).toContain(
        `<link rel="alternate" hreflang="en" href="${publicOrigin}/en/" />`,
      );
      expect(homepage).toContain(
        `<link rel="alternate" hreflang="x-default" href="${publicOrigin}/" />`,
      );
      expect(homepage).toContain(`<meta property="og:url" content="${publicOrigin}/"`);
      expect(homepage).toContain(
        `<meta property="og:image" content="${publicOrigin}/brand/hoox-open-graph.png"`,
      );
      expect(homepage).toContain(
        `<meta name="twitter:image" content="${publicOrigin}/brand/hoox-open-graph.png"`,
      );
      expect(homepage).toContain('<meta name="twitter:card" content="summary_large_image"');

      // /en 308 规范化跳转到 /en/
      const enRedirect = await fetch(`${origin}/en?utm_source=hn`, { redirect: "manual" });
      expect(enRedirect.status).toBe(308);
      expect(enRedirect.headers.get("location")).toBe("/en/?utm_source=hn");

      const enHomepage = await (await fetch(`${origin}/en/`, { headers })).text();
      expect(enHomepage).toContain(`<link rel="canonical" href="${publicOrigin}/en/"`);
      expect(enHomepage).toContain(
        `<link rel="alternate" hreflang="zh-CN" href="${publicOrigin}/" />`,
      );
      expect(enHomepage).toContain(
        `<link rel="alternate" hreflang="en" href="${publicOrigin}/en/" />`,
      );
      expect(enHomepage).toContain(
        `<meta property="og:image" content="${publicOrigin}/brand/hoox-open-graph-en.png"`,
      );
      expect(enHomepage).toContain(
        `<meta name="twitter:image" content="${publicOrigin}/brand/hoox-open-graph-en.png"`,
      );

      expect(await (await fetch(origin)).text()).not.toContain('rel="canonical"');
      expect(
        await (
          await fetch(origin, { headers: { "x-hoox-public-origin": `${publicOrigin}/app` } })
        ).text(),
      ).not.toContain('rel="canonical"');

      const robotsResponse = await fetch(`${origin}/robots.txt`, { headers });
      expect(robotsResponse.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(robotsResponse.headers.get("cache-control")).toBe("no-cache");
      expect(await robotsResponse.text()).toContain(`Sitemap: ${publicOrigin}/sitemap.xml`);

      const sitemap = await fetch(`${origin}/sitemap.xml`, { headers });
      expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      expect(sitemap.headers.get("cache-control")).toBe("no-cache");
      const sitemapXml = await sitemap.text();
      expect(sitemapXml).toContain(`<loc>${publicOrigin}/</loc>`);
      expect(sitemapXml).toContain(`<loc>${publicOrigin}/en/</loc>`);
      expect(sitemapXml).toContain(`hreflang="en" href="${publicOrigin}/en/"`);
      expect(sitemapXml).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/u);

      for (const path of [
        "/app",
        "/app/",
        "/app/thread/123",
        "/join",
        "/join/",
        "/?error=access_denied",
        "/index.html?error=",
        "/en/?error=access_denied",
      ]) {
        const page = await (await fetch(`${origin}${path}`, { headers })).text();
        expect(page).toContain('<meta name="robots" content="noindex, nofollow"');
        expect(page).not.toContain('rel="canonical"');
      }

      // 未知非工作台路径返回真实 404，避免 Soft 404
      expect((await fetch(`${origin}/does-not-exist`)).status).toBe(404);
    },
  );
});

it("回环代理配置双语官网和两端的入口，缺省或非法 origin 时回退同站路径", async () => {
  const [workspace, admin] = await Promise.all([
    readFile("runtime-ts/apps/web/workspace.html", "utf8"),
    readFile("runtime-ts/apps/admin-web/index.html", "utf8"),
  ]);
  const headers = {
    "x-hoox-user-origin": "https://app.example.invalid",
    "x-hoox-admin-origin": "https://admin.example.invalid",
  };
  await withStaticServer(
    {
      "index.html": renderLandingBody("zh-CN"),
      "en/index.html": renderLandingBody("en"),
      "workspace.html": workspace,
    },
    async (origin) => {
      for (const path of ["/", "/en/"]) {
        const page = await (await fetch(`${origin}${path}`, { headers })).text();
        expect(page.match(/href="https:\/\/app\.example\.invalid\/"/gu)).toHaveLength(2);
        expect(page).toContain('href="https://admin.example.invalid/"');
        const defaults = await (await fetch(`${origin}${path}`)).text();
        expect(defaults).toContain('href="/app"');
        expect(defaults).toContain('href="/admin/"');
      }
      const app = await (await fetch(`${origin}/app`, { headers })).text();
      expect(app).toContain('name="hoox-admin-origin" content="https://admin.example.invalid"');
      const invalid = { "x-hoox-admin-origin": "https://admin.example.invalid/admin" };
      const fallback = await (await fetch(`${origin}/app`, { headers: invalid })).text();
      expect(fallback).toContain('name="hoox-admin-origin" content=""');
    },
  );
  await withStaticServer({ "index.html": admin }, async (origin) => {
    const page = await (await fetch(`${origin}/runs`, { headers })).text();
    expect(page).toContain('name="hoox-user-origin" content="https://app.example.invalid"');
    expect(await (await fetch(origin)).text()).toContain('name="hoox-user-origin" content=""');
  });
});

it("用户端开关控制中英文营销首页和全部工作台入口，不控制静态文件或后台站点", async () => {
  let disabled = true;
  const api = createServer((request, reply) => {
    expect(request.url).toBe("/v1/public/user-app");
    expect(request.method).toBe("HEAD");
    reply.writeHead(disabled ? 404 : 200).end();
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const address = api.address();
  if (address === null || typeof address === "string") throw new Error("无回环地址");
  const apiOrigin = `http://127.0.0.1:${address.port}`;
  try {
    await withStaticServer(
      {
        "index.html": "Hoox 首页",
        "en/index.html": "Hoox English Home",
        "workspace.html": "Hoox 工作台",
        "favicon.ico": "icon",
      },
      async (origin) => {
        const headers = { "x-hoox-mount": "workspace" };
        for (const path of [
          "/",
          "/index.html",
          "/en",
          "/en/",
          "/en/index.html",
          "/?error=access_denied",
          "/app",
          "/app/thread_orders",
          "/join",
          "/join/",
          "/workspace.html",
        ]) {
          expect((await fetch(`${origin}${path}`, { redirect: "manual" })).status).toBe(404);
          expect(
            (await fetch(`${origin}${path}`, { method: "HEAD", redirect: "manual" })).status,
          ).toBe(404);
        }
        expect((await fetch(`${origin}/favicon.ico`)).status).toBe(200);
        expect((await fetch(`${origin}/threads/thread_orders`, { headers })).status).toBe(404);
        disabled = false;
        expect(await (await fetch(`${origin}/`)).text()).toBe("Hoox 首页");
        expect(await (await fetch(`${origin}/en/`)).text()).toBe("Hoox English Home");
        expect(await (await fetch(`${origin}/app/thread_orders`)).text()).toBe("Hoox 工作台");
        expect(await (await fetch(`${origin}/join`)).text()).toBe("Hoox 工作台");
      },
      apiOrigin,
    );
    disabled = true;
    await withStaticServer(
      { "index.html": "Hoox 控制台" },
      async (origin) => {
        expect(await (await fetch(origin)).text()).toBe("Hoox 控制台");
      },
      apiOrigin,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      api.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it("根挂载复用工作台与后台构建，保留同站入口与静态资源的缓存语义", async () => {
  const [workspace, admin] = await Promise.all([
    readFile("runtime-ts/apps/web/workspace.html", "utf8"),
    readFile("runtime-ts/apps/admin-web/index.html", "utf8"),
  ]);
  const asset = "export {};";
  await withStaticServer(
    {
      "index.html": "<title>官网</title>",
      "en/index.html": "<title>Website</title>",
      "workspace.html": workspace,
      "manifest.webmanifest": '{"start_url":"/app"}',
      "assets/example.js": asset,
    },
    async (origin) => {
      const headers = {
        "x-hoox-mount": "workspace",
        "x-hoox-public-origin": "https://hoox.example.invalid",
      };
      for (const path of ["/", "/threads/thread_example?team=tenant_example", "/join"]) {
        const response = await fetch(`${origin}${path}`, { headers });
        expect(response.headers.get("cache-control")).toBe("no-cache");
        const html = await response.text();
        expect(html).toContain('name="hoox-root-mount" content="1"');
        expect(html).toContain('name="hoox-public-origin" content="https://hoox.example.invalid"');
        expect(html).toContain('href="/workspace.webmanifest"');
      }
      expect(await (await fetch(origin)).text()).toContain("<title>官网</title>");
      for (const path of ["/en/", "/admin/runs", "/assets/missing.js"]) {
        expect((await fetch(`${origin}${path}`, { headers })).status).toBe(404);
      }
      const manifest = await fetch(`${origin}/workspace.webmanifest`, { headers });
      expect(await manifest.json()).toEqual({ start_url: "/" });
      expect(manifest.headers.get("cache-control")).toBe("no-cache");
      const original = await fetch(`${origin}/manifest.webmanifest`);
      expect(await original.json()).toEqual({ start_url: "/app" });
      const resource = await fetch(`${origin}/assets/example.js`, { headers });
      expect(resource.headers.get("cache-control")).toContain("immutable");
      expect(await resource.text()).toBe(asset);
    },
  );
  await withStaticServer(
    {
      "index.html": admin.replaceAll('href="/brand/', 'href="/admin/brand/'),
      "brand/favicon-32.png": "icon",
    },
    async (origin) => {
      const headers = { "x-hoox-mount": "admin" };
      for (const path of ["/", "/runs", "/agent-definitions/agent_example"]) {
        const page = await (await fetch(`${origin}${path}`, { headers })).text();
        expect(page).toContain('name="hoox-root-mount" content="1"');
        expect(page).toContain('href="/brand/favicon-32.png"');
      }
      expect(await (await fetch(origin)).text()).toContain('href="/admin/brand/favicon-32.png"');
      expect((await fetch(`${origin}/brand/favicon-32.png`, { headers })).status).toBe(200);
      expect((await fetch(`${origin}/assets/missing.js`, { headers })).status).toBe(404);
    },
  );
});

it("只有不带参数的公开首页允许 Cloudflare 短时缓存", async () => {
  await withStaticServer(
    {
      "index.html": "<title>官网</title>",
      "en/index.html": "<title>Website</title>",
      "workspace.html": "<title>Workspace</title>",
      "assets/example.js": "export {};",
    },
    async (origin) => {
      const edge = async (path: string, headers = {}) => {
        const response = await fetch(`${origin}${path}`, { headers });
        return response.headers.get("cloudflare-cdn-cache-control");
      };
      for (const path of ["/", "/en/"]) {
        expect(await edge(path)).toBe("max-age=60");
        expect((await fetch(`${origin}${path}`)).headers.get("cache-control")).toBe("no-cache");
      }
      // OAuth 回调、工作台、子域名根挂载和构建资源都不受影响
      for (const path of ["/?error=access_denied", "/?ref=x", "/app", "/assets/example.js"])
        expect(await edge(path)).toBeNull();
      expect(await edge("/", { "x-hoox-mount": "workspace" })).toBeNull();
    },
  );
  // 用户端关闭时的 404 不缓存
  const closed = createServer((_request, response) => response.writeHead(404).end());
  closed.listen(0, "127.0.0.1");
  await once(closed, "listening");
  const address = closed.address();
  if (!address || typeof address === "string") throw new Error("缺少端口");
  try {
    await withStaticServer(
      { "index.html": "<title>官网</title>", "workspace.html": "<title>Workspace</title>" },
      async (origin) => {
        const response = await fetch(origin);
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
      },
      `http://127.0.0.1:${address.port}`,
    );
  } finally {
    closed.close();
  }
});

it("示例后台在用户端关闭时仍可访问，深链回退到自身外壳且不供收录", async () => {
  await withStaticServer(
    {
      "index.html": "<!doctype html><title>Hoox</title>",
      "workspace.html": "<!doctype html><title>Workspace</title>",
      "admin-demo/index.html": "<!doctype html><title>Sample</title>",
      "admin-demo/assets/app.js": "export {};",
    },
    async (origin) => {
      const bare = await fetch(`${origin}/admin-demo?lang=en`, { redirect: "manual" });
      expect(bare.status).toBe(308);
      expect(bare.headers.get("location")).toBe("/admin-demo/?lang=en");
      for (const path of ["/admin-demo/", "/admin-demo/runs/city-operations/run-deposit"]) {
        const page = await fetch(`${origin}${path}`);
        expect(page.status).toBe(200);
        expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
        expect(page.headers.get("cache-control")).toBe("no-cache");
        expect(await page.text()).toContain("<title>Sample</title>");
      }
      const asset = await fetch(`${origin}/admin-demo/assets/app.js`);
      expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect((await fetch(`${origin}/admin-demo/assets/missing.js`)).status).toBe(404);
      for (const headers of [{ "x-hoox-mount": "workspace" }]) {
        expect((await fetch(`${origin}/admin-demo/`, { headers })).status).toBe(404);
      }
    },
  );
});
