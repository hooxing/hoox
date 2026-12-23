import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { resolveBuildInfo } from "./build-info.js";

// 示例后台是独立产物：装配真实后台组件与内置示例数据，不参与真实后台构建。
export default defineConfig({
  root: resolve(import.meta.dirname, "demo-admin"),
  base: "/admin-demo/",
  envDir: false,
  publicDir: resolve(import.meta.dirname, "../../public"),
  define: { __HOOX_BUILD_INFO__: JSON.stringify(resolveBuildInfo(process.env)) },
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, "../web/dist/admin-demo"),
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes('"use client"'))
          return;
        warn(warning);
      },
    },
  },
  preview: { host: "127.0.0.1", port: 4190 },
});
