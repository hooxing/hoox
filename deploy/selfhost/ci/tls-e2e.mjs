// TLS 代理后的浏览器与命令行实跑：流式不被攒住、会话 Cookie、网页收发与文件、导入、命令行授权。
// 前提：已对同一地址跑过 `verify.mjs`（首次安装），且装好 Playwright Chromium 并构建了命令行。
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { STREAM_MARKER, STREAM_PARTS, STREAM_PAUSE_MS } from "./stub-model.mjs";
import { account } from "./verify.mjs";

const app = process.env.HOOX_APP_URL ?? "https://hoox.test";
const files = process.env.HOOX_FILES_URL ?? "https://files.hoox.test";
// 保留缓冲的对照代理。
const buffered = process.env.HOOX_BUFFERED_URL ?? "https://hoox.test:8444";
const work = process.env.HOOX_E2E_DIR ?? "tls-e2e";
const cli = fileURLToPath(
  new URL("../../../runtime-ts/packages/cli/dist/hoox.js", import.meta.url),
);
const cliEnv = { ...process.env, HOOX_CREDENTIAL_DIR: join(work, "cli"), HOOX_LANG: "zh" };

async function api(base, path, { token, body } = {}) {
  const response = await fetch(`${base}/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined
        ? {}
        : { "content-type": "application/json", "idempotency-key": randomUUID() }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert(response.ok, `${path} HTTP ${response.status}`);
  return (await response.json()).data;
}

/** 第一段比第二段早到多少毫秒；代理攒住事件时接近 0。 */
async function streamLead(base, token) {
  const thread = await api(base, "/v1/threads", { token, body: { title: "Streaming check" } });
  const run = await api(base, `/v1/threads/${thread.id}/runs`, {
    token,
    body: { input: `${STREAM_MARKER}: reply in two parts.` },
  });
  const response = await fetch(`${base}/api/v1/threads/${thread.id}/runs/${run.id}/events/stream`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(90_000),
  });
  assert(response.ok, `事件流 HTTP ${response.status}`);
  const decoder = new TextDecoder();
  const arrived = [];
  let received = "";
  for await (const chunk of response.body) {
    received += decoder.decode(chunk, { stream: true });
    for (const [index, part] of STREAM_PARTS.entries())
      if (received.includes(part)) arrived[index] ??= Date.now();
    if (arrived[0] !== undefined && arrived[1] !== undefined) return arrived[1] - arrived[0];
  }
  throw new Error("事件流结束时没有收到两段回复");
}

async function checkStreaming(token) {
  const lead = await streamLead(app, token);
  assert(lead > STREAM_PAUSE_MS / 2, `流式事件被代理攒住：两段只相隔 ${lead} ms`);
  const control = await streamLead(buffered, token);
  assert(control < 2_000, `对照代理没有攒住事件（相隔 ${control} ms），流式检查无法证明问题`);
  console.log(`流式回复未被攒住：经代理两段相隔 ${lead} ms，缓冲对照组 ${control} ms。`);
}

/** 全新安装默认不开放注册，管理员打开后网页注册才可用。 */
async function openRegistration(token) {
  const headers = { authorization: `Bearer ${token}` };
  const url = `${app}/v1/admin/control/identity`;
  const current = (await (await fetch(url, { headers })).json()).data;
  assert.equal(current.registrationEnabled, false, "全新安装应默认关闭开放注册");
  const response = await fetch(url, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json", "idempotency-key": randomUUID() },
    body: JSON.stringify({
      expectedVersionToken: current.versionToken,
      emailPasswordEnabled: current.emailPasswordEnabled,
      emailVerificationEnabled: current.emailVerificationEnabled,
      smtpPort: current.smtpPort,
      smtpSecure: current.smtpSecure,
      registrationEnabled: true,
      phoneEnabled: current.phoneEnabled,
      providers: current.providers.map(({ key }) => ({ key, enabled: false, clientId: "" })),
      reason: "TLS E2E opens sign-up",
    }),
  });
  assert(response.ok, `打开开放注册 HTTP ${response.status}`);
}

async function userApp(browser, adminToken) {
  const context = await browser.newContext({ locale: "zh-CN", ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try {
    await page.goto(`${app}/app`);
    await page.getByRole("tab", { name: "登录" }).waitFor();
    await page.getByRole("tab", { name: "注册" }).waitFor({ state: "detached" });
    await openRegistration(adminToken);
    await page.reload();
    // 内置本地账号用 Bearer 令牌，不发 Cookie；用网页注册的账号覆盖 Cookie 会话。
    await page.getByRole("tab", { name: "注册" }).click();
    await page.getByLabel("用户名").fill("Browser CI");
    await page.getByLabel("邮箱").fill(`browser-${randomUUID()}@example.invalid`);
    await page.getByLabel("密码", { exact: true }).fill(account.password);
    await page.getByLabel("确认密码").fill(account.password);
    await page.getByRole("button", { name: "创建账号" }).click();

    const composer = page.getByPlaceholder(/描述任务/u);
    await composer.waitFor();
    const session = (await context.cookies()).find((cookie) =>
      cookie.name.includes("session_token"),
    );
    assert(session?.name.startsWith("__Secure-") && session.secure, "会话 Cookie 缺少 Secure");

    await composer.fill(`${STREAM_MARKER}: 请分两段回复`);
    await page.getByRole("button", { name: "发送任务" }).click();
    await page.getByText(STREAM_PARTS[0]).first().waitFor();
    assert.equal(await page.getByText(STREAM_PARTS[1]).count(), 0, "网页没有逐段显示回复");
    await page.getByText(STREAM_PARTS[1]).first().waitFor();

    // 超过 nginx 默认的 1 MB 请求体上限。附件会让 Worker 准备沙箱，占位配置下这次任务会失败，
    // 这里只核对上传与下载。
    const name = "browser-check.txt";
    const content = Buffer.alloc(2 * 1024 * 1024, "hoox self-host browser check\n");
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles({ name, mimeType: "text/plain", buffer: content });
    await composer.fill("请读一下这个附件");
    // 文件随消息一起进云盘，上传成功后还要等消息提交完成。
    const [uploaded, submitted] = await Promise.all([
      page.waitForResponse((response) =>
        response.url().startsWith(`${app}/api/v1/resources/uploads`),
      ),
      page.waitForResponse(
        (response) => response.request().method() === "POST" && response.url().endsWith("/inputs"),
      ),
      page.getByRole("button", { name: "发送任务" }).click(),
    ]);
    assert(uploaded.ok(), "网页上传附件失败");
    assert(submitted.ok(), "带附件的消息没有发出");

    await page.locator(".cloud-drive-entry").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTitle(`下载 ${name}`).first().click(),
    ]);
    assert.equal(new URL(download.url()).origin, files, "下载应走文件域名");
    assert((await readFile(await download.path())).equals(content), "下载内容与上传不一致");
    console.log(
      "用户端通过：默认无注册入口、打开后注册登录、Secure Cookie、逐段回复、网页上传下载。",
    );
  } catch (error) {
    await page.screenshot({ path: join(work, "user-app.png") });
    throw error;
  } finally {
    await context.close();
  }
}

/** 运行命令行并解析 --json 输出；失败时返回退出码。 */
async function hoox(...args) {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args, "--json"], {
      env: cliEnv,
    });
    return { code: 0, ...JSON.parse(stdout) };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, ...JSON.parse(error.stdout) };
  }
}

/** 启动 `hoox login`，等它打印授权链接。 */
function startLogin() {
  const child = spawn(
    process.execPath,
    [cli, "login", app, "--no-browser", "--name", "CI terminal"],
    { env: cliEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  const link = new Promise((resolve, reject) => {
    const read = (chunk) => {
      output += chunk;
      const match = output.match(/https?:\/\/\S+cli-code=[A-Z0-9]{8}/u);
      if (match) resolve(match[0]);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => reject(new Error(`hoox login 提前退出 ${code}：${output}`)));
  });
  const done = new Promise((resolve) => child.once("close", resolve));
  return { child, link, done };
}

async function adminAndCli(browser) {
  const context = await browser.newContext({ locale: "zh-CN", ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  let login;
  try {
    await page.goto(`${app}/admin/`);
    await page.getByLabel("管理员邮箱").fill(account.email);
    await page.getByLabel("密码").fill(account.password);
    await page.getByRole("button", { name: /^登\s*录$/u }).click();
    await page.getByRole("button", { name: /退出登录/u }).waitFor();

    // 页面内导入后列表应直接出现新 Agent，不刷新页面。
    const example = await readFile(
      new URL("../../../examples/agents/general-work-assistant.yaml", import.meta.url),
      "utf8",
    );
    // 示例的定义 ID 已被 verify.mjs 占用，另起 ID 才是新建；后缀让脚本可对同一实例重跑。
    const suffix = randomUUID().slice(0, 8);
    const named = (id, name) =>
      example
        .replace(/^( {2}id:).*$/mu, `$1 ${id}_${suffix}`)
        .replace(/^(\s*displayName:).*$/mu, `$1 ${name} ${suffix}`);
    await page.goto(`${app}/admin/agent-definitions`);
    await page.getByRole("button", { name: "新建 Agent", exact: true }).click();
    await page.getByRole("menuitem", { name: "导入 YAML" }).click();
    await page
      .getByRole("textbox", { name: "Agent YAML 配置" })
      .fill(named("agent_web_import", "网页导入检查"));
    await page.getByRole("button", { name: "校验配置" }).click();
    await page.getByRole("button", { name: "确认导入为草稿" }).click();
    await page
      .getByRole("cell", { name: new RegExp(`网页导入检查 ${suffix}`, "u") })
      .first()
      .waitFor();

    login = startLogin();
    const link = new URL(await login.link);
    assert.equal(link.origin, app, `授权链接应使用公开地址，实际 ${link.origin}`);
    await page.goto(link.href);
    await page.getByRole("button", { name: "授权 hoox 命令行" }).click();
    await page.getByText("授权完成。请回到终端继续。").waitFor();
    assert.equal(await login.done, 0, "hoox login 没有拿到授权");

    const status = await hoox("auth", "status");
    assert(status.code === 0 && status.ok, "只读操作失败");
    const file = join(work, "cli-agent.yaml");
    await writeFile(file, named("agent_cli_push", "命令行写入检查"));
    const pushed = await hoox("push", file);
    assert(pushed.code === 0 && pushed.ok, `写操作失败：${pushed.error?.code}`);
    await page.goto(`${app}/admin/agent-definitions`);
    await page
      .getByRole("cell", { name: new RegExp(`命令行写入检查 ${suffix}`, "u") })
      .first()
      .waitFor();

    // 留一份令牌副本，证明退出后服务端也拒绝它，而不只是本机删掉了文件。
    const saved = await readFile(join(work, "cli", Buffer.from(app).toString("base64url")), "utf8");
    const logout = await hoox("logout");
    assert(logout.code === 0 && logout.status === "revoked", `hoox logout 失败：${logout.code}`);
    const rejected = await fetch(`${app}/v1/admin/control/agent-access`, {
      headers: { authorization: `Bearer ${saved.trim()}` },
    });
    assert.equal(rejected.status, 401, `退出后旧凭据仍可访问，HTTP ${rejected.status}`);
    assert.equal((await hoox("auth", "status")).code, 3, "退出后命令行仍能访问");
    const again = await hoox("logout");
    assert(again.code === 0 && again.status === "not_logged_in", "重复退出应当成功");
    await page.getByRole("button", { name: /退出登录/u }).click();
    await page.getByLabel("管理员邮箱").waitFor();
    console.log(
      "后台与命令行通过：导入即时可见、浏览器授权、只读与写操作、hoox logout 与后台退出。",
    );
  } catch (error) {
    await page.screenshot({ path: join(work, "admin.png") });
    throw error;
  } finally {
    login?.child.kill();
    await context.close();
  }
}

await mkdir(work, { recursive: true });
const { accessToken } = await api(app, "/v1/installation/login", { body: account });
await checkStreaming(accessToken);
const browser = await chromium.launch({
  args: ["--host-resolver-rules=MAP *.test 127.0.0.1"],
});
try {
  await userApp(browser, accessToken);
  await adminAndCli(browser);
} finally {
  await browser.close();
}
