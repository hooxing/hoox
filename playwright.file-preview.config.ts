import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./runtime-ts/apps/web/browser-tests",
  testMatch: "*.spec.ts",
  outputDir: ".tmp/file-preview-results",
  timeout: 45000,
  workers: 1,
  use: {
    locale: "zh-CN",
    baseURL: "http://127.0.0.1:4188",
    viewport: { width: 1440, height: 960 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    // 首页面向所有访客，三维播放与降级在三种引擎上都要成立。
    {
      name: "firefox",
      testMatch: "landing-horse.spec.ts",
      use: {
        browserName: "firefox",
        // Linux 上的无头 Firefox 没有显示环境就建不了 WebGL，CI 用 Xvfb 提供。
        headless: !process.env.DISPLAY,
        launchOptions: { firefoxUserPrefs: { "webgl.force-enabled": true } },
      },
    },
    {
      name: "webkit",
      testMatch: "landing-horse.spec.ts",
      use: { browserName: "webkit" },
    },
  ],
  webServer: {
    command: "pnpm --filter @hoox/web dev --port 4188",
    url: "http://127.0.0.1:4188/browser-tests/file-preview.html",
    // 禁止复用已有进程：陈旧的 Vite 服务可能指向旧依赖或旧页面，测试必须验证本次启动的服务。
    reuseExistingServer: false,
  },
});
