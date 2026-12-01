import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

const project = "hoox-quickstart";
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function stopQuickstartProcesses() {
  const pidsPath = ".tmp/development-runtime/pids.json";
  if (!existsSync(pidsPath)) return;
  const state = JSON.parse(await readFile(pidsPath, "utf8"));
  const pids = Object.values(state.launched ?? {}).filter(Number.isInteger);
  for (const pid of pids) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const active = pids.filter((pid) => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch (error) {
        return error.code !== "ESRCH";
      }
    });
    if (active.length === 0) return;
    if (attempt === 29)
      for (const pid of active) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    await sleep(100);
  }
  throw new Error("Quickstart application processes remain after stop");
}
function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${args.join(" ")} failed`);
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean);
}
function allContainers() {
  return docker(["ps", "-aq"]).sort();
}
function allVolumes() {
  return docker(["volume", "ls", "-q"]).sort();
}
function projectContainers() {
  return docker(["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`]).sort();
}
function projectVolumes() {
  return docker([
    "volume",
    "ls",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
  ]).sort();
}
const ownedContainers = projectContainers();
const ownedVolumes = projectVolumes();
await stopQuickstartProcesses();
if (!existsSync(".env")) {
  console.log("No quickstart containers or volumes were created; cleanup is a no-op.");
  process.exit(0);
}
const otherContainers = allContainers().filter((id) => !ownedContainers.includes(id));
const otherVolumes = allVolumes().filter((name) => !ownedVolumes.includes(name));
const down = spawnSync(
  "docker",
  [
    "compose",
    "--project-name",
    project,
    "--env-file",
    ".env",
    "-f",
    "docker-compose.quickstart.yml",
    "down",
    "--volumes",
  ],
  { stdio: "inherit" },
);
if (down.status !== 0) throw new Error("Quickstart Compose cleanup failed");
if (projectContainers().length !== 0 || projectVolumes().length !== 0)
  throw new Error("Quickstart-owned containers or volumes remain after cleanup");
if (
  JSON.stringify(allContainers().filter((id) => !ownedContainers.includes(id))) !==
  JSON.stringify(otherContainers)
)
  throw new Error("Cleanup changed containers outside the quickstart project");
if (
  JSON.stringify(allVolumes().filter((name) => !ownedVolumes.includes(name))) !==
  JSON.stringify(otherVolumes)
)
  throw new Error("Cleanup changed volumes outside the quickstart project");
console.log(
  `Removed only ${ownedContainers.length} quickstart containers and ${ownedVolumes.length} quickstart volumes; other containers and volumes are unchanged.`,
);
