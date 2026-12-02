import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const image = "quay.io/keycloak/keycloak:26.3.3";
const host = "keycloak.example.com";
const port = 8443;
const issuer = `https://${host}:${port}/realms/hoox`;
const clientId = "hoox-e2e";
const clientSecret = "ci-only-keycloak-client-secret-2026";
const testPassword = "CI-only-placeholder-passphrase-2026";
const adminPassword = "CI-only-keycloak-admin-2026";
const temp = join(process.env.RUNNER_TEMP, "hoox-oidc-e2e");
const containerName = `hoox-keycloak-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
const trustFile = "/usr/local/share/ca-certificates/hoox-oidc-e2e.crt";
let keycloakStarted = false;
let quickstartStarted = false;
let quickstartCleanupFailed = false;
let hostsAdded = false;
let certTrusted = false;
let browserCertTrusted = false;
const api = "http://127.0.0.1:3001";
const adminApi = "http://127.0.0.1:3003";
const appUrl = "http://127.0.0.1:4173/app";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "inherit", ...options });
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status ?? result.error?.message})`,
    );
}
async function waitFor(label, operation, attempts = 90) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const value = await operation();
      if (value) return value;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`${label} did not become ready`);
}
async function json(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text.slice(0, 400);
  }
  if (!response.ok)
    throw new Error(
      `${options.method ?? "GET"} ${new URL(url).pathname} HTTP ${response.status}: ${JSON.stringify(body).slice(0, 400)}`,
    );
  return { response, body };
}
async function keycloakAdminToken() {
  const form = new URLSearchParams({
    username: "admin",
    password: adminPassword,
    grant_type: "password",
    client_id: "admin-cli",
  });
  const { body } = await json(
    `https://${host}:${port}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
    },
  );
  return body.access_token;
}
async function keycloakAdmin(path, token, method = "GET", body) {
  const { response } = await json(`https://${host}:${port}/admin/realms${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return response;
}
async function startKeycloak() {
  run("sudo", ["install", "-m", "0644", join(temp, "tls.crt"), trustFile]);
  run("sudo", ["update-ca-certificates"]);
  certTrusted = true;
  const nssDatabase = join(process.env.HOME, ".pki/nssdb");
  run("mkdir", ["-p", nssDatabase]);
  if (spawnSync("certutil", ["-L", "-d", `sql:${nssDatabase}`], { stdio: "ignore" }).status !== 0)
    run("certutil", ["-N", "--empty-password", "-d", `sql:${nssDatabase}`]);
  run("certutil", [
    "-A",
    "-d",
    `sql:${nssDatabase}`,
    "-n",
    "Hoox OIDC E2E",
    "-t",
    "C,,",
    "-i",
    join(temp, "tls.crt"),
  ]);
  browserCertTrusted = true;
  const hosts = await readFile("/etc/hosts", "utf8");
  if (hosts.split(String.fromCharCode(10)).some((entry) => entry.split(/\s+/u).includes(host)))
    throw new Error(`${host} already has an /etc/hosts entry`);
  run("sudo", [
    "sh",
    "-c",
    `printf "
127.0.0.1 ${host} # hoox-oidc-e2e
" >> /etc/hosts`,
  ]);
  hostsAdded = true;
  run("docker", ["pull", image]);
  run("docker", [
    "run",
    "--detach",
    "--name",
    containerName,
    "--publish",
    `${port}:8443`,
    "--volume",
    `${temp}:/opt/keycloak/conf/certs:ro`,
    "--env",
    "KC_BOOTSTRAP_ADMIN_USERNAME=admin",
    "--env",
    `KC_BOOTSTRAP_ADMIN_PASSWORD=${adminPassword}`,
    "--env",
    `KC_HOSTNAME=https://${host}:${port}`,
    "--env",
    "KC_HOSTNAME_STRICT=true",
    image,
    "start-dev",
    "--https-port=8443",
    "--https-certificate-file=/opt/keycloak/conf/certs/tls.crt",
    "--https-certificate-key-file=/opt/keycloak/conf/certs/tls.key",
  ]);
  keycloakStarted = true;
  await waitFor(
    "Keycloak HTTPS",
    async () =>
      (await fetch(`https://${host}:${port}/realms/master/.well-known/openid-configuration`)).ok,
  );
  const token = await keycloakAdminToken();
  await keycloakAdmin("", token, "POST", {
    realm: "hoox",
    enabled: true,
    displayName: "Hoox E2E",
    registrationAllowed: false,
    clients: [],
  }).catch(async (error) => {
    if (!String(error).includes("HTTP 409")) throw error;
  });
  await keycloakAdmin("/hoox/clients", token, "POST", {
    clientId,
    name: "Hoox E2E",
    enabled: true,
    protocol: "openid-connect",
    publicClient: false,
    standardFlowEnabled: true,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false,
    clientAuthenticatorType: "client-secret",
    secret: clientSecret,
    redirectUris: [`${api}/api/auth/callback/custom`],
    webOrigins: [api, appUrl],
  });
  for (const [username, email, verified] of [
    ["oidc-verified", "oidc-verified@example.invalid", true],
    ["oidc-unverified", "existing@example.invalid", false],
  ]) {
    const response = await keycloakAdmin("/hoox/users", token, "POST", {
      username,
      enabled: true,
      email,
      emailVerified: verified,
      firstName: username,
      lastName: "E2E",
      credentials: [{ type: "password", value: testPassword, temporary: false }],
    });
    if (response.status !== 201) throw new Error(`Keycloak test user ${username} was not created`);
  }
}

async function configureIdentity(accessToken, current, enabled) {
  const body = {
    expectedVersionToken: current.versionToken,
    emailPasswordEnabled: true,
    emailVerificationEnabled: false,
    smtpPort: 465,
    smtpSecure: true,
    registrationEnabled: true,
    phoneEnabled: false,
    providers: current.providers.map(({ key }) => ({ key, enabled: false, clientId: "" })),
    customOidc: enabled
      ? {
          enabled: true,
          displayName: "Keycloak E2E 登录",
          protocol: "oidc",
          issuerUrl: issuer,
          scopes: ["openid", "profile", "email"],
          clientId,
          clientSecret,
          disableBuiltinLogin: false,
          tokenEndpointAuth: "client_secret_basic",
        }
      : {
          enabled: false,
          displayName: "Keycloak E2E 登录",
          protocol: "oidc",
          issuerUrl: issuer,
          scopes: ["openid", "profile", "email"],
          clientId,
          disableBuiltinLogin: false,
        },
    reason: enabled ? "Keycloak OIDC E2E" : "Keycloak OIDC E2E cleanup",
  };
  return json(`${adminApi}/v1/admin/control/identity`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify(body),
  });
}

async function setupHoox() {
  const { body: status } = await json(`${api}/v1/installation`);
  if (status.data.initialized || status.data.setupTokenRequired)
    throw new Error("Expected fresh quickstart installation");
  const { body: setup } = await json(`${api}/v1/installation/administrator`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "oidc-admin@example.invalid",
      password: testPassword,
      displayName: "OIDC E2E Administrator",
    }),
  });
  const accessToken = setup.data.accessToken;
  const { body: before } = await json(`${adminApi}/v1/admin/control/identity`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  await configureIdentity(accessToken, before.data, true);
  const { body: publicConfig } = await json(`${api}/v1/auth/config`);
  if (
    !publicConfig.data.emailPasswordEnabled ||
    publicConfig.data.customOidc?.displayName !== "Keycloak E2E 登录"
  )
    throw new Error("Configured identity provider is not visible in public auth configuration");
  return accessToken;
}

async function signUpExistingAccount() {
  const response = await fetch(`${api}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(appUrl).origin },
    body: JSON.stringify({
      name: "Existing account",
      email: "existing@example.invalid",
      password: testPassword,
    }),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    throw new Error(
      `Existing-account fixture signup failed (${response.status}, ${failure.code ?? "unknown"})`,
    );
  }
  const cookies = response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
  const { body: oldSession } = await json(`${api}/v1/auth/exchange`, {
    method: "POST",
    headers: { cookie: cookies },
  });
  return { cookies, userId: oldSession.data.profile.id };
}

async function assertStateMismatch() {
  const response = await fetch(`${api}/api/auth/sign-in/social`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4173" },
    body: JSON.stringify({ provider: "custom", callbackURL: appUrl }),
  });
  if (!response.ok)
    throw new Error(`Could not start OAuth state-mismatch probe (${response.status})`);
  const cookies = response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
  const started = await response.json();
  const authorization = new URL(started.url);
  const expectedState = authorization.searchParams.get("state");
  if (!authorization.href.startsWith(issuer) || !expectedState)
    throw new Error("Social sign-in did not produce a Keycloak authorization request with state");
  const callback = new URL(`${api}/api/auth/callback/custom`);
  callback.searchParams.set("code", "invalid-code");
  callback.searchParams.set("state", `${expectedState}-mismatch`);
  const denied = await fetch(callback, { headers: { cookie: cookies }, redirect: "manual" });
  if (denied.status < 300 || denied.status >= 400)
    throw new Error(`Mismatched OAuth state was not rejected by callback (HTTP ${denied.status})`);
  const check = await fetch(`${api}/v1/auth/exchange`, {
    method: "POST",
    headers: { cookie: cookies },
  });
  if (check.status !== 401)
    throw new Error(
      `Mismatched state unexpectedly produced an account session (HTTP ${check.status})`,
    );
}

async function browserLogin(email) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(appUrl, { waitUntil: "networkidle" });
    const loginButton = page.getByRole("button", { name: "Keycloak E2E 登录", exact: true });
    await loginButton.waitFor({ state: "visible" });
    await loginButton.click();
    await page.waitForURL(/keycloak\.example\.com/u);
    await page
      .locator("#username")
      .fill(email === "oidc-verified@example.invalid" ? "oidc-verified" : "oidc-unverified");
    await page.locator("#password").fill(testPassword);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL((url) => url.hostname === "127.0.0.1" && url.port === "4173", {
      timeout: 30000,
    });
    await page.waitForFunction(() => localStorage.getItem("hoox.auth-session.v2") !== null, {
      timeout: 30000,
    });
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("hoox.auth-session.v2") ?? "null"),
    );
    if (!saved?.profile?.id || !saved?.accessToken)
      throw new Error("User app did not persist the exchanged Hoox session");
    return { session: saved, page, context, browser };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function main() {
  await startKeycloak();
  if (existsSync(".env")) throw new Error("Refusing to use a pre-existing .env file");
  await writeFile(join(temp, "quickstart-created"), "true", { flag: "wx" });
  quickstartStarted = true;
  run("corepack", ["pnpm", "quickstart", "--no-browser"]);
  const accessToken = await setupHoox();
  const existing = await signUpExistingAccount();
  await assertStateMismatch();
  const verified = await browserLogin("oidc-verified@example.invalid");
  if (verified.session.profile.email !== "oidc-verified@example.invalid")
    throw new Error("Verified Keycloak email was not used for the Hoox account");
  await verified.browser.close();
  const unverified = await browserLogin("existing@example.invalid");
  if (unverified.session.profile.id === existing.userId)
    throw new Error("Unverified OIDC email was linked to the existing account");
  if (!unverified.session.profile.email.endsWith("@identity.hoox.invalid"))
    throw new Error("Unverified OIDC email was not replaced with the isolated synthetic address");
  await unverified.browser.close();
  const { body: current } = await json(`${adminApi}/v1/admin/control/identity`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  await configureIdentity(accessToken, current.data, false);
  const { body: publicConfig } = await json(`${api}/v1/auth/config`);
  if (publicConfig.data.customOidc !== undefined)
    throw new Error("Disabled provider remained in public auth configuration");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(appUrl, { waitUntil: "networkidle" });
    if (await page.getByRole("button", { name: "Keycloak E2E 登录", exact: true }).count())
      throw new Error("Disabled provider button is still visible");
  } finally {
    await browser.close();
  }
  console.log(
    "Keycloak OIDC E2E passed: UI button, verified login/callback/session exchange, mismatched state rejection, unverified-email isolation, disabled-provider UI.",
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      "## Keycloak OIDC E2E\n\n真实 Keycloak 26.3.3 已通过 Hoox 管理接口配置；浏览器完成 verified OIDC 回调与 Hoox 会话交换，并验证 state 不匹配拒绝、未验证邮箱隔离和关闭后入口消失。\n",
    );
}

try {
  await main();
} finally {
  if (quickstartStarted && existsSync(".env")) {
    const cleanup = spawnSync("corepack", ["pnpm", "quickstart:clean", "--", "--yes"], {
      encoding: "utf8",
      stdio: "inherit",
    });
    if (cleanup.status !== 0) {
      process.exitCode = 1;
      quickstartCleanupFailed = true;
    } else await unlink(".env").catch(() => {});
  }
  if (keycloakStarted) spawnSync("docker", ["rm", "--force", containerName], { stdio: "ignore" });
  if (hostsAdded) {
    const cleanHosts = spawnSync(
      "sudo",
      ["sed", "-i", "/127\\.0\\.0\\.1 keycloak\\.example\\.com # hoox-oidc-e2e$/d", "/etc/hosts"],
      { stdio: "inherit" },
    );
    if (cleanHosts.status !== 0) process.exitCode = 1;
  }
  if (browserCertTrusted) {
    spawnSync(
      "certutil",
      ["-D", "-d", `sql:${join(process.env.HOME, ".pki/nssdb")}`, "-n", "Hoox OIDC E2E"],
      { stdio: "inherit" },
    );
  }
  if (certTrusted) {
    spawnSync("sudo", ["rm", "-f", trustFile], { stdio: "inherit" });
    spawnSync("sudo", ["update-ca-certificates"], { stdio: "inherit" });
  }
  if (!quickstartCleanupFailed) await rm(temp, { recursive: true, force: true });
}
