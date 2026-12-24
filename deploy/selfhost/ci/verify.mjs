// 走一遍「创建管理员 → 配好模型 → 发布 Agent → 用户端收到回复 → 上传并下载文件」。
// `verify.mjs` 用于全新安装；`verify.mjs existing` 在恢复备份后核对同一批数据。
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { STUB_REPLY } from "./stub-model.mjs";

const app = process.env.HOOX_APP_URL ?? "http://localhost:8080";
const api = process.env.HOOX_API_URL ?? `${app}/api`;
const admin = process.env.HOOX_ADMIN_URL ?? app;
const modelUrl = process.env.HOOX_MODEL_URL ?? "https://127.0.0.1:8443/v1";
const statePath = process.env.HOOX_VERIFY_STATE ?? "selfhost-verify-state.json";
const account = {
  email: "selfhost-ci@example.invalid",
  password: "CI-only-placeholder-passphrase-2026",
};
const fileText = "Hoox self-host attachment check\n";

async function call(url, { token, body, headers = {}, expect, method } = {}) {
  const raw = body instanceof Uint8Array;
  const response = await fetch(url, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined || raw ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  if (expect === undefined ? !response.ok : response.status !== expect)
    throw new Error(`${new URL(url).pathname} HTTP ${response.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text).data;
  } catch {
    return text;
  }
}

const keyed = () => ({ "idempotency-key": randomUUID() });

async function waitForReply(token, threadId, runId) {
  const deadline = Date.now() + 120_000;
  let status = "unknown";
  while (Date.now() < deadline) {
    const runs = await call(`${api}/v1/threads/${threadId}/runs`, { token });
    status = runs.items.find((entry) => entry.id === runId)?.status ?? "missing";
    if (status === "succeeded") {
      const events = await call(`${api}/v1/threads/${threadId}/runs/${runId}/events`, { token });
      if (JSON.stringify(events).includes(STUB_REPLY)) return;
      throw new Error("Run 成功但事件里没有模型回复");
    }
    if (status === "failed" || status === "cancelled") break;
    await delay(2_000);
  }
  throw new Error(`用户端没有拿到模型回复，Run 状态：${status}`);
}

async function downloadFile(token, resource) {
  const delivery = await call(
    `${api}/v1/resources/${resource.resourceId}/versions/${resource.versionId}/download`,
    { token },
  );
  const url = delivery.url ?? delivery.downloadUrl;
  if (!url) throw new Error(`下载接口没有返回地址：${Object.keys(delivery).join(",")}`);
  const response = await fetch(url, { headers: { origin: app } });
  const content = await response.text();
  if (!response.ok || content !== fileText) throw new Error(`对象下载 HTTP ${response.status}`);
  return { url, allowOrigin: response.headers.get("access-control-allow-origin") };
}

async function checkRouting() {
  for (const [path, expected] of [
    ["/app", 200],
    ["/admin/", 200],
    ["/api/live", 200],
    ["/api/internal/evaluation-attachment-command", 404],
  ]) {
    const response = await fetch(`${app}${path}`);
    if (response.status !== expected)
      throw new Error(`${path} 应返回 ${expected}，实际 ${response.status}`);
  }
}

async function firstRun() {
  const status = await call(`${api}/v1/installation`);
  if (status.initialized || !status.setupTokenRequired) throw new Error("全新安装应要求安装令牌");
  const profile = { ...account, displayName: "CI Administrator" };
  await call(`${api}/v1/installation/administrator`, { body: profile, expect: 401 });
  const session = await call(`${api}/v1/installation/administrator`, {
    body: profile,
    headers: { "x-hoox-setup-token": process.env.HOOX_SETUP_TOKEN ?? "" },
  });
  const token = session.accessToken;

  await call(`${admin}/v1/admin/control/model-providers/current`, {
    method: "PUT",
    token,
    headers: keyed(),
    body: {
      providerKey: "selfhost-stub",
      displayName: "Self-host CI model",
      protocol: "openai-completions",
      baseUrl: modelUrl,
      apiKey: "ci-placeholder-model-key",
      defaultModelId: "stub-model",
      models: [
        {
          id: "stub-model",
          name: "stub-model",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 16_000,
        },
      ],
      expectedGeneration: 0,
    },
  });

  const yaml = await readFile(
    new URL("../../../examples/agents/general-work-assistant.yaml", import.meta.url),
    "utf8",
  );
  const imported = await call(`${admin}/v1/admin/control/agent-definitions/import`, {
    token,
    headers: keyed(),
    body: { yaml, dryRun: false },
  });
  const definitionId = imported.definition.id;
  const definitions = await call(`${admin}/v1/admin/control/agent-definitions`, { token });
  const item = definitions.items.find((entry) => entry.definition.id === definitionId);
  const revisions = await call(
    `${admin}/v1/admin/control/agent-definitions/${definitionId}/revisions`,
    { token },
  );
  const draft = (revisions.items ?? revisions).find((entry) => entry.status === "draft");
  await call(
    `${admin}/v1/admin/control/agent-definitions/${definitionId}/revisions/${draft.id}/publish`,
    { token, headers: keyed(), body: { expectedGeneration: item.definition.generation } },
  );

  const userApp = await call(`${admin}/v1/admin/control/user-app`, { token });
  await call(`${admin}/v1/admin/control/user-app`, {
    method: "PUT",
    token,
    headers: keyed(),
    body: {
      enabled: true,
      agentDefinitionId: definitionId,
      expectedGeneration: userApp.generation,
      requestId: randomUUID(),
    },
  });

  const resource = await call(`${api}/v1/resources/uploads`, {
    token,
    body: new TextEncoder().encode(fileText),
    headers: {
      ...keyed(),
      "content-type": "application/octet-stream",
      "x-file-name": "selfhost-check.txt",
      "x-file-media-type": "text/plain",
    },
  });
  const delivery = await downloadFile(token, resource);
  if (delivery.allowOrigin !== app)
    throw new Error(`对象下载的 CORS 头应为 ${app}，实际 ${delivery.allowOrigin}`);

  const thread = await call(`${api}/v1/threads`, {
    token,
    headers: keyed(),
    body: { title: "Self-host check" },
  });
  const run = await call(`${api}/v1/threads/${thread.id}/runs`, {
    token,
    headers: keyed(),
    body: { input: "Reply with one short sentence." },
  });
  await waitForReply(token, thread.id, run.id);
  await writeFile(statePath, JSON.stringify({ threadId: thread.id, runId: run.id, resource }));
  console.log("首次安装流程通过：发布 Agent 后用户端收到回复，文件上传下载正常。");
}

async function existing() {
  const state = JSON.parse(await readFile(statePath, "utf8"));
  const session = await call(`${api}/v1/installation/login`, { body: account });
  await waitForReply(session.accessToken, state.threadId, state.runId);
  await downloadFile(session.accessToken, state.resource);
  console.log("恢复核对通过：账号、对话记录与文件都在。");
}

// HOOX_PUBLIC_URL 为 HTTPS（TLS 在网关之前终止）时，登录 Cookie 必须带 Secure。
async function secureCookie() {
  const origin = process.env.HOOX_PUBLIC_URL;
  if (!origin?.startsWith("https://")) throw new Error("需要 HTTPS 的 HOOX_PUBLIC_URL");
  const response = await fetch(`${api}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ ...account, email: "cookie-ci@example.invalid", name: "Cookie CI" }),
  });
  if (!response.ok) throw new Error(`注册接口 HTTP ${response.status}`);
  const cookies = response.headers.getSetCookie();
  const session = cookies.find((cookie) => cookie.includes("session_token="));
  if (!session?.startsWith("__Secure-") || !/;\s*Secure(;|$)/i.test(session))
    throw new Error("HTTPS 部署的会话 Cookie 缺少 Secure");
  console.log("会话 Cookie 带 __Secure- 前缀和 Secure 属性。");
}

await checkRouting().catch((error) => {
  if (process.env.HOOX_SKIP_ROUTING !== "true") throw error;
});
const modes = { "first-run": firstRun, existing, "secure-cookie": secureCookie };
await modes[process.argv[2] ?? "first-run"]();
