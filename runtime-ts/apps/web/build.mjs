import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { brotliCompress } from "node:zlib";
import { build } from "vite";
import { landingHtml } from "./landing-html.mjs";
import { applyRobotsOrigin, parseSiteOrigin, renderSitemap } from "./landing-metadata.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const adminRoot = fileURLToPath(new URL("../admin-web/", import.meta.url));
const outDir = join(root, "dist");
const { values } = parseArgs({
  options: {
    "site-origin": { type: "string" },
    "privacy-url": { type: "string" },
    "terms-url": { type: "string" },
    "admin-demo-only": { type: "boolean", default: false },
  },
});

async function compressAssets(assets) {
  await Promise.all(
    (await readdir(assets))
      .filter((name) => /\.(?:css|js|mjs)$/u.test(name))
      .map(async (name) => {
        const path = join(assets, name);
        await writeFile(`${path}.br`, await promisify(brotliCompress)(await readFile(path)));
      }),
  );
}

async function buildAdminDemo() {
  // 免登录示例后台：真实后台组件装配内置示例数据，输出到 dist/admin-demo。
  await build({ configFile: join(adminRoot, "vite.demo-admin.config.ts") });
  await compressAssets(join(outDir, "admin-demo/assets"));
}

if (values["admin-demo-only"]) {
  await buildAdminDemo();
  process.exit(0);
}
const origin = parseSiteOrigin(values["site-origin"]);
if (values["site-origin"] !== undefined && !origin) {
  throw new Error("--site-origin 必须是 HTTP(S) 站点源");
}

function policyLink(key) {
  const value = values[key];
  if (value === undefined) return undefined;
  const url = typeof value === "string" && URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`--${key} 必须是无凭据的 HTTP(S) 链接`);
  }
  return url.href;
}

const links = { privacyUrl: policyLink("privacy-url"), termsUrl: policyLink("terms-url") };
await build({
  root,
  build: {
    outDir,
    rollupOptions: {
      input: {
        index: join(root, "index.html"),
        en: join(root, "en/index.html"),
        workspace: join(root, "workspace.html"),
      },
    },
  },
  plugins: [
    landingHtml({ origin, links }),
    {
      // 首页脚本由入口动态加载。提前声明，慢网上不必等入口执行完再多一次往返，也不会排在影片后面。
      name: "hoox-landing-modulepreload",
      transformIndexHtml: {
        order: "post",
        handler(html, { bundle }) {
          if (!html.includes('data-surface="landing"')) return;
          const page = Object.values(bundle).find(
            (chunk) =>
              chunk.type === "chunk" && chunk.facadeModuleId?.endsWith("/src/landing/page.js"),
          );
          return [page.fileName, ...page.imports].map((name) => ({
            tag: "link",
            attrs: { rel: "modulepreload", crossorigin: true, href: `/${name}` },
            injectTo: "head",
          }));
        },
      },
    },
  ],
});

// 各展示入口在所属应用中装配真实组件，独立构建以免改变工作台或后台的产品分包。
for (const [appRoot, entries] of [
  [root, ["workspace"]],
  [adminRoot, ["admin"]],
]) {
  await build({
    root: appRoot,
    configFile: false,
    envFile: false,
    publicDir: false,
    esbuild: { jsx: "automatic" },
    worker: { format: "es" },
    plugins: [
      {
        name: "hoox-preview-csp",
        transformIndexHtml: {
          order: "pre",
          handler() {
            return [
              {
                tag: "meta",
                attrs: {
                  "http-equiv": "Content-Security-Policy",
                  content: [
                    "default-src 'none'",
                    "script-src 'self'",
                    "style-src 'self' 'unsafe-inline'",
                    "img-src 'self' data: blob:",
                    "font-src 'self' data:",
                    "connect-src 'none'",
                    "frame-src 'self' blob:",
                    "worker-src 'self' blob:",
                    "form-action 'none'",
                    "base-uri 'none'",
                  ].join("; "),
                },
                injectTo: "head-prepend",
              },
            ];
          },
        },
      },
    ],
    build: {
      outDir,
      emptyOutDir: false,
      assetsDir: `landing-preview/assets/${entries[0]}`,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: entries.map((entry) => join(appRoot, "landing-preview", `${entry}.html`)),
        onwarn(warning, warn) {
          if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes('"use client"'))
            return;
          warn(warning);
        },
      },
    },
  });
}

await buildAdminDemo();

// 脚本和样式另存 .br 副本，静态服务直接发送，不在请求时压缩。
await compressAssets(join(outDir, "assets"));

const licenses = join(outDir, "licenses");
await mkdir(licenses, { recursive: true });
const adminRequire = createRequire(join(adminRoot, "package.json"));
await Promise.all([
  copyFile(join(root, "src/landing/OFL-Noto-Sans-SC.txt"), join(licenses, "noto-sans-sc.txt")),
  copyFile(
    new URL("../../vendor/lobe-provider-icons/LICENSE", import.meta.url),
    join(licenses, "lobe-provider-icons.txt"),
  ),
  ...["geist", "jetbrains-mono"].map((family) =>
    copyFile(
      adminRequire.resolve(`@fontsource-variable/${family}/LICENSE`),
      join(licenses, `${family}.txt`),
    ),
  ),
  copyFile(
    join(root, "src/landing/preview/CC-BY-4.0.txt"),
    join(licenses, "bike-sharing-cc-by-4.0.txt"),
  ),
  copyFile(join(root, "src/landing/preview/SOURCE.md"), join(licenses, "landing-sources.md")),
  copyFile(join(root, "src/landing/horse/SOURCE.md"), join(licenses, "landing-horse-source.md")),
]);
const robots = await readFile(join(root, "robots.txt"), "utf8");
await writeFile(join(outDir, "robots.txt"), applyRobotsOrigin(robots, origin));
await writeFile(join(outDir, "sitemap.xml"), renderSitemap(origin));
