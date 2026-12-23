import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./runtime-ts/apps/admin-web/browser-tests",
  testMatch: "*.spec.ts",
  outputDir: ".tmp/admin-web-browser-results",
  timeout: 45000,
  workers: 2,
  use: {
    locale: "zh-CN",
    baseURL: "http://127.0.0.1:4189",
    viewport: { width: 1440, height: 960 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "pnpm --filter @hoox/admin-web dev --port 4189",
      url: "http://127.0.0.1:4189/admin/",
      reuseExistingServer: false,
    },
    {
      // 示例后台验证构建产物：网络请求清单与 CSP 只有产物才作数。
      command:
        "pnpm --filter @hoox/admin-web exec vite build -c vite.demo-admin.config.ts && pnpm --filter @hoox/admin-web exec vite preview -c vite.demo-admin.config.ts --strictPort",
      url: "http://127.0.0.1:4190/admin-demo/",
      reuseExistingServer: false,
    },
  ],
});
