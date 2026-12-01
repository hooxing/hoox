import { spawnSync } from "node:child_process";
import { quickstartProjectName } from "./quickstart-project.mjs";

const project = quickstartProjectName(process.cwd());
const guardVolume = "hoox-quickstart-preexisting-guard";
function run(args, allowFailure = false) {
  const result = spawnSync(args[0], args.slice(1), { encoding: "utf8" });
  if (!allowFailure && result.status !== 0)
    throw new Error(result.stderr || `${args.join(" ")} failed`);
  return result;
}
const initialContainers = run([
  "docker",
  "ps",
  "-aq",
  "--filter",
  `label=com.docker.compose.project=${project}`,
]).stdout.trim();
const initialVolumes = run([
  "docker",
  "volume",
  "ls",
  "-q",
  "--filter",
  `label=com.docker.compose.project=${project}`,
]).stdout.trim();
if (initialContainers || initialVolumes)
  throw new Error(`Compose project ${project} has pre-existing containers or volumes`);
run([
  "docker",
  "volume",
  "create",
  "--label",
  `com.docker.compose.project=${project}`,
  guardVolume,
]);
const blocked = run(["node", "scripts/quickstart.mjs"], true);
const guardExists = run([
  "docker",
  "volume",
  "ls",
  "-q",
  "--filter",
  `name=${guardVolume}`,
]).stdout.trim();
run(["docker", "volume", "rm", guardVolume]);
if (blocked.status === 0 || !blocked.stderr.includes("拒绝启动") || guardExists !== guardVolume)
  throw new Error("Quickstart did not safely refuse a pre-existing Compose project volume");
console.log("Quickstart safely refuses a pre-existing project volume without removing it.");
