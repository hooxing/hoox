import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${args.join(" ")} failed`);
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean).sort();
}
if (!existsSync(".env")) {
  console.log("Quickstart did not create an environment; no cleanup needed.");
  process.exit(0);
}
const ownerId = readFileSync(".env", "utf8").match(/^QUICKSTART_OWNER_ID=(.+)$/mu)?.[1];
if (!ownerId) throw new Error("Quickstart owner ID is missing");
const guardVolume = "hoox-quickstart-unowned-cleanup-guard";
const guardContainer = docker([
  "create",
  "--name",
  "hoox-quickstart-unowned-cleanup-guard",
  "--label",
  "com.docker.compose.project=hoox-quickstart",
  "postgres:17.12-alpine",
])[0];
docker(["volume", "create", "--label", "com.docker.compose.project=hoox-quickstart", guardVolume]);
const beforeContainers = docker(["ps", "-aq"]);
const beforeVolumes = docker(["volume", "ls", "-q"]);
const ownedContainers = docker([
  "ps",
  "-aq",
  "--filter",
  `label=com.hoox.quickstart.owner=${ownerId}`,
]);
const ownedVolumes = docker([
  "volume",
  "ls",
  "-q",
  "--filter",
  `label=com.hoox.quickstart.owner=${ownerId}`,
]);
const clean = spawnSync("corepack", ["pnpm", "quickstart:clean", "--", "--yes"], {
  stdio: "inherit",
});
if (clean.status !== 0) throw new Error("Marked-resource cleanup failed");
const afterContainers = docker(["ps", "-aq"]);
const afterVolumes = docker(["volume", "ls", "-q"]);
if (!afterVolumes.includes(guardVolume))
  throw new Error("Cleanup removed an unowned project volume");
if (!afterContainers.includes(guardContainer.slice(0, 12)))
  throw new Error("Cleanup removed an unowned project container");
docker(["volume", "rm", guardVolume]);
docker(["rm", guardContainer]);
if (
  JSON.stringify(afterContainers) !==
  JSON.stringify(beforeContainers.filter((id) => !ownedContainers.includes(id)))
)
  throw new Error("Cleanup changed containers beyond this Quickstart owner marker");
if (
  JSON.stringify(afterVolumes) !==
  JSON.stringify(beforeVolumes.filter((name) => !ownedVolumes.includes(name)))
)
  throw new Error("Cleanup changed volumes beyond this Quickstart owner marker");
console.log(
  `Cleanup verified: removed only ${ownedContainers.length} marked containers and ${ownedVolumes.length} marked volumes.`,
);
