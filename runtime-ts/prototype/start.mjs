import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { capability } from "./common.mjs";
import { port, startInfrastructure, until } from "./infra.mjs";

const dir = process.argv[2] || (await mkdtemp(join(tmpdir(), "hoox-proto-")));
if (process.argv[2]) await mkdir(dir, { mode: 0o700 });
const children = new Set();
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of [...children].reverse()) child.kill("SIGTERM");
  await Promise.all(
    [...children].map((p) =>
      p.exitCode !== null || p.signalCode ? null : new Promise((ok) => p.once("exit", ok)),
    ),
  );
  await rm(dir, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
try {
  const cfg = await startInfrastructure(dir, children, capability);
  const token = () => randomBytes(24).toString("hex");
  Object.assign(cfg, {
    apiPort: await port(),
    remotePort: await port(),
    remoteToken: token(),
    identities: [
      ["A", "alice"],
      ["A", "alex"],
      ["B", "bob"],
    ].map(([tenant, actor]) => ({ tenant, actor, token: token() })),
  });
  await writeFile(join(dir, "config.json"), JSON.stringify(cfg), { mode: 0o600 });
  for (const role of ["remote", "api", "worker"]) {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL(`./${role}.mjs`, import.meta.url)), dir],
      { stdio: "inherit" },
    );
    children.add(child);
    await writeFile(join(dir, `${role}.pid`), String(child.pid));
  }
  await until(async () => {
    if (!(await fetch(`http://127.0.0.1:${cfg.apiPort}/health`)).ok) throw Error("API not ready");
  });
  await writeFile(join(dir, "ready"), "ready");
  console.log("ready", dir);
} catch (e) {
  process.exitCode = 1;
  console.error(e.code || e.message);
  await stop();
}
