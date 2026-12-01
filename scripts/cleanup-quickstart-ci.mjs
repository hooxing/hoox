import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { quickstartProjectName } from "./quickstart-project.mjs";

function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${args.join(" ")} failed`);
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean).sort();
}
if (!existsSync(".env")) {
  console.log("Quickstart did not create an environment; no cleanup needed.");
  process.exit(0);
}
const env = readFileSync(".env", "utf8");
const ownerId = env.match(/^QUICKSTART_OWNER_ID=(.+)$/mu)?.[1];
const project = env.match(/^QUICKSTART_COMPOSE_PROJECT_NAME=(.+)$/mu)?.[1];
if (!ownerId || !project) throw new Error("Quickstart ownership metadata is missing");
const secondProject = quickstartProjectName(`${process.cwd()}-independent-copy`);
if (secondProject === project)
  throw new Error("Different repository roots produced the same Compose project name");
const baselineContainers = docker(["ps", "-aq"]);
const baselineVolumes = docker(["volume", "ls", "-q"]);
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
const guardVolume = "quickstart-unowned-cleanup-guard";
const secondProjectVolume = `${secondProject}_isolation_guard`;
docker(["volume", "create", "--label", `com.docker.compose.project=${project}`, guardVolume]);
const guardContainer = docker([
  "create",
  "--name",
  "quickstart-unowned-cleanup-guard",
  "--label",
  `com.docker.compose.project=${project}`,
  "--volume",
  `${guardVolume}:/var/lib/postgresql/data`,
  "postgres:17.12-alpine",
])[0];
docker([
  "volume",
  "create",
  "--label",
  `com.docker.compose.project=${secondProject}`,
  "--label",
  `com.hoox.quickstart.owner=${ownerId}`,
  secondProjectVolume,
]);
const copiedEnv = env.replace(
  /^QUICKSTART_COMPOSE_PROJECT_NAME=.*$/mu,
  `QUICKSTART_COMPOSE_PROJECT_NAME=${secondProject}`,
);
let copiedEnvCleanup;
try {
  writeFileSync(".env", copiedEnv);
  copiedEnvCleanup = spawnSync("corepack", ["pnpm", "quickstart:clean", "--", "--yes"], {
    encoding: "utf8",
  });
} finally {
  writeFileSync(".env", env);
}
if (copiedEnvCleanup.status === 0)
  throw new Error("Cleanup accepted a .env copied from a different checkout");
if (!`${copiedEnvCleanup.stdout}${copiedEnvCleanup.stderr}`.includes("复制了其他 checkout 的 .env"))
  throw new Error("Copied .env cleanup failed without the expected ownership warning");
if (!docker(["volume", "ls", "-q"]).includes(secondProjectVolume))
  throw new Error("Copied .env cleanup removed a resource belonging to another project");
const clean = spawnSync("corepack", ["pnpm", "quickstart:clean", "--", "--yes"], {
  stdio: "inherit",
});
if (clean.status !== 0) throw new Error("Marked-resource cleanup failed");
const afterCleanupContainers = docker(["ps", "-aq"]);
const afterCleanupVolumes = docker(["volume", "ls", "-q"]);
if (!afterCleanupVolumes.includes(guardVolume))
  throw new Error("Cleanup removed an unowned volume in this project");
if (!afterCleanupVolumes.includes(secondProjectVolume))
  throw new Error("Cleanup affected an owner-marked volume from another Compose project");
if (!afterCleanupContainers.includes(guardContainer.slice(0, 12)))
  throw new Error("Cleanup removed an unowned container in this project");
docker(["rm", guardContainer]);
docker(["volume", "rm", guardVolume, secondProjectVolume]);
const finalContainers = docker(["ps", "-aq"]);
const finalVolumes = docker(["volume", "ls", "-q"]);
if (
  JSON.stringify(finalContainers) !==
  JSON.stringify(baselineContainers.filter((id) => !ownedContainers.includes(id)))
)
  throw new Error("Cleanup changed containers beyond this Quickstart owner marker");
if (
  JSON.stringify(finalVolumes) !==
  JSON.stringify(baselineVolumes.filter((name) => !ownedVolumes.includes(name)))
)
  throw new Error(
    `Cleanup changed volumes beyond this Quickstart owner marker: unexpected ${finalVolumes.filter((name) => !baselineVolumes.includes(name)).join(", ") || "(none)"}; missing ${baselineVolumes.filter((name) => !ownedVolumes.includes(name) && !finalVolumes.includes(name)).join(", ") || "(none)"}`,
  );
console.log(
  `Cleanup verified: removed only ${ownedContainers.length} marked containers and ${ownedVolumes.length} marked volumes; project ${secondProject} remained isolated.`,
);
