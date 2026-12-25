import { randomUUID } from "node:crypto";
import { readFile, appendFile } from "node:fs/promises";

const base = "http://127.0.0.1";
const startedAt = Number(process.env.QUICKSTART_STARTED_AT);
const adminPage = await fetch(`${base}:4174/admin/`);
if (!adminPage.ok) throw new Error(`Admin first-setup page HTTP ${adminPage.status}`);
const page = await adminPage.text();
if (!page.includes("/admin/")) throw new Error("Admin page did not serve the setup application");
const statusResponse = await fetch(`${base}:3001/v1/installation`);
if (!statusResponse.ok) throw new Error(`Installation status HTTP ${statusResponse.status}`);
const status = (await statusResponse.json()).data;
if (status.initialized || status.setupTokenRequired)
  throw new Error("Expected uninitialized loopback setup without a setup token");
const setupResponse = await fetch(`${base}:3001/v1/installation/administrator`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    email: "quickstart-ci@example.invalid",
    password: "CI-only-placeholder-passphrase-2026",
    displayName: "CI Administrator",
  }),
});
if (!setupResponse.ok) throw new Error(`First administrator setup HTTP ${setupResponse.status}`);
const session = (await setupResponse.json()).data;
if (typeof session.accessToken !== "string")
  throw new Error("First setup did not return an administrator session");
const identityResponse = await fetch(`${base}:3001/v1/auth/config`);
if (!identityResponse.ok) throw new Error(`Identity configuration HTTP ${identityResponse.status}`);
if ((await identityResponse.json()).data.registrationEnabled !== false)
  throw new Error("Open sign-up must be off on a fresh installation");
const yaml = await readFile("examples/agents/general-work-assistant.yaml", "utf8");
const importResponse = await fetch(`${base}:3003/v1/admin/control/agent-definitions/import`, {
  method: "POST",
  headers: {
    authorization: `Bearer ${session.accessToken}`,
    "content-type": "application/json",
    "idempotency-key": randomUUID(),
  },
  body: JSON.stringify({ yaml, dryRun: false }),
});
if (!importResponse.ok)
  throw new Error(
    `Example Agent import HTTP ${importResponse.status}: ${(await importResponse.text()).slice(0, 500)}`,
  );
const result = (await importResponse.json()).data;
if (result.definition?.id !== "agent_work_assistant")
  throw new Error("Agent import response did not identify the expected Definition");
const listResponse = await fetch(`${base}:3003/v1/admin/control/agent-definitions`, {
  headers: { authorization: `Bearer ${session.accessToken}` },
});
if (!listResponse.ok) throw new Error(`Imported Agent list HTTP ${listResponse.status}`);
const list = (await listResponse.json()).data;
if (!list.items.some((item) => item.definition.id === "agent_work_assistant"))
  throw new Error("Imported Agent was not persisted in the admin catalog");
const elapsedSeconds = Math.round(Date.now() / 1000 - startedAt);
const elapsed = `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
const summary = `Quickstart E2E: 4 README steps; completed first administrator setup and imported the example Agent, stopping before model configuration; elapsed ${elapsed}.
`;
console.log(summary.trim());
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `## Developer quickstart E2E

${summary}`,
  );
