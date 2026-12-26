import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { serveConsumer } from "./npm-consumer/server.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const tarballs = resolve(process.argv[2] ?? ".tmp/npm-tarballs");
const json = async (path) => JSON.parse(await readFile(join(root, path), "utf8"));
const sdk = await json("runtime-ts/packages/sdk/package.json");
const ui = await json("runtime-ts/packages/chat-ui/package.json");
const tools = (await json("package.json")).devDependencies;
const webTools = (await json("runtime-ts/apps/web/package.json")).devDependencies;
const reactMajor = process.argv[3] ?? "19";
assert.ok(["18", "19"].includes(reactMajor), "React 版本参数应为 18 或 19");
const react =
  reactMajor === "18"
    ? {
        react: "18.3.1",
        "react-dom": "18.3.1",
        "@types/react": "18.3.12",
        "@types/react-dom": "18.3.1",
      }
    : Object.fromEntries(
        ["react", "react-dom", "@types/react", "@types/react-dom"].map((name) => [
          name,
          ui.devDependencies[name],
        ]),
      );
const cwd = await mkdtemp(join(tmpdir(), "hoox-npm-consumer-"));
const command = promisify(execFile);

try {
  await writeFile(join(cwd, "package.json"), '{"type":"module","private":true}\n');
  await command(
    "npm",
    [
      "--userconfig",
      devNull,
      "--globalconfig",
      join(cwd, "unused-npmrc"),
      "install",
      "--registry=https://registry.npmjs.org/",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefer-offline",
      "--save-exact",
      join(tarballs, `hooxing-sdk-${sdk.version}.tgz`),
      join(tarballs, `hooxing-chat-ui-${ui.version}.tgz`),
      ...Object.entries(react).map(([name, version]) => `${name}@${version}`),
      `@types/node@${tools["@types/node"]}`,
      `typescript@${tools.typescript}`,
      `vite@${webTools.vite}`,
    ],
    { cwd, timeout: 90_000 },
  );
  for (const [dir, files] of [
    ["examples/npm-consumer", ["run.mjs", "index.html", "main.tsx", "tsconfig.json"]],
    ["scripts/npm-consumer", ["check-sdk.mjs", "types.ts"]],
    ["examples/api-backend", ["main.mjs", "sales.csv"]],
  ]) {
    for (const name of files) await copyFile(join(root, dir, name), join(cwd, name));
  }
  await command(process.execPath, ["node_modules/typescript/bin/tsc"], { cwd });
  const build = await command(process.execPath, ["node_modules/vite/bin/vite.js", "build"], {
    cwd,
  });
  assert.doesNotMatch(build.stderr, /externalized for browser compatibility/u);
  console.log(
    `Node ${process.version} / React ${react.react}：独立 npm 安装、严格类型检查和 Vite 生产构建通过`,
  );

  const fixture = await serveConsumer(join(cwd, "dist"));
  try {
    const env = {
      ...process.env,
      HOOX_API_ORIGIN: fixture.origin,
      HOOX_API_KEY: "fixture-backend-key",
      HOOX_AGENT_ID: fixture.agentId,
      HOOX_LANG: "en",
      TMPDIR: cwd,
      TEMP: cwd,
      TMP: cwd,
    };
    const node = (entry) => command(process.execPath, [entry], { cwd, env, timeout: 15_000 });
    await node("check-sdk.mjs");
    const run = await node("run.mjs");
    assert.equal(run.stdout, "**Hello from Hoox**\nsucceeded\n");
    for (const language of ["zh-CN", "en"]) {
      env.HOOX_LANG = language;
      const upload = await node("main.mjs");
      assert.match(upload.stdout, /Hello from Hoox/u);
      assert.match(upload.stdout, /succeeded/u);
    }
    const downloads = (await readdir(cwd)).filter((path) => path.startsWith("hoox-deliverables-"));
    assert.equal(downloads.length, 2);
    for (const path of downloads) {
      assert.equal(
        await readFile(join(cwd, path, "1-summary.csv"), "utf8"),
        "item,total\nfixture,2\n",
      );
    }
    console.log("SDK：发起 Run、SSE 续连去重、错误、验签与双语文件示例通过");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error));
      await page.goto(fixture.origin);
      const chat = page.getByRole("region", { name: "Chat" });
      await expect(chat).toBeVisible();
      await expect(chat).toHaveCSS("gap", "12px");
      const input = page.getByPlaceholder("Type a message…");
      await input.fill("Hello, Hoox!");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(chat.locator("strong").getByText("Hello from Hoox")).toBeVisible();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
    assert.deepEqual(fixture.failures, []);
    assert.deepEqual(fixture.cursors, [
      [false, undefined],
      [false, "attempt-fixture-1"],
      [false, undefined],
      [false, "attempt-fixture-1"],
      [false, undefined],
      [false, "attempt-fixture-1"],
      [true, undefined],
      [true, "attempt-fixture-1"],
    ]);
    console.log("Chromium：生产包样式渲染、发送消息和流式 Markdown 回复通过");
  } finally {
    fixture.server.closeAllConnections();
    await new Promise((closed) => fixture.server.close(closed));
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
