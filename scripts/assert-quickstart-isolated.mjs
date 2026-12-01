import { spawnSync } from "node:child_process";

const project = "hoox-quickstart";
function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || "Docker resource inspection failed");
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean);
}
const containers = docker(["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`]);
const volumes = docker([
  "volume",
  "ls",
  "-q",
  "--filter",
  `label=com.docker.compose.project=${project}`,
]);
if (containers.length || volumes.length)
  throw new Error(`Refusing to run: project ${project} already owns containers or volumes`);
console.log(`Compose project ${project} has no pre-existing containers or volumes.`);
