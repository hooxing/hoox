import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { quickstartProjectName } from "./quickstart-project.mjs";

const ownerLabel = "com.hoox.quickstart.owner";
const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.some((arg) => arg !== "--yes")) {
  console.error("用法：pnpm quickstart:clean [--yes]");
  process.exit(2);
}
function docker(args) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `docker ${args.join(" ")} failed`);
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean);
}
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
    if (!active.length) return;
    if (attempt === 29) for (const pid of active) process.kill(-pid, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Quickstart application processes remain after stop");
}

try {
  if (!existsSync(".env"))
    throw new Error(
      "未找到 .env；无法验证 Quickstart 所有权标记。请恢复本次运行的 .env 后重试；未删除任何容器或卷。",
    );
  const env = await readFile(".env", "utf8");
  const ownerId = env.match(/^QUICKSTART_OWNER_ID=(.+)$/mu)?.[1];
  const project = env.match(/^QUICKSTART_COMPOSE_PROJECT_NAME=(.+)$/mu)?.[1];
  if (!ownerId || !/^[0-9a-f-]{36}$/iu.test(ownerId))
    throw new Error(".env 缺少有效 QUICKSTART_OWNER_ID；为保护数据，拒绝清理。");
  const expectedProject = quickstartProjectName(process.cwd());
  if (project !== expectedProject)
    throw new Error(
      `.env 中的 Compose project (${project || "缺失"}) 与当前仓库计算值 (${expectedProject}) 不一致；可能复制了其他 checkout 的 .env。为保护数据，拒绝清理。`,
    );
  const projectLabel = `label=com.docker.compose.project=${expectedProject}`;
  const ownerFilter = `label=${ownerLabel}=${ownerId}`;
  const containers = docker(["ps", "-aq", "--filter", projectLabel, "--filter", ownerFilter]);
  const volumes = docker(["volume", "ls", "-q", "--filter", projectLabel, "--filter", ownerFilter]);
  const unownedContainers = docker(["ps", "-aq", "--filter", projectLabel]).filter(
    (id) => !containers.includes(id),
  );
  const unownedVolumes = docker(["volume", "ls", "-q", "--filter", projectLabel]).filter(
    (name) => !volumes.includes(name),
  );
  console.log("将删除以下仅属于本次 Quickstart 标记的资源：");
  console.log(`容器：${containers.length ? containers.join(", ") : "（无）"}`);
  console.log(`卷：${volumes.length ? volumes.join(", ") : "（无）"}`);
  if (unownedContainers.length || unownedVolumes.length) {
    console.log("以下同 project 但没有本次所有权标记的资源将保留：");
    console.log(`容器：${unownedContainers.join(", ") || "（无）"}`);
    console.log(`卷：${unownedVolumes.join(", ") || "（无）"}`);
  }
  if (!args.includes("--yes")) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question("确认删除以上已标记资源？输入 yes 继续：");
    prompt.close();
    if (answer !== "yes") throw new Error("用户未确认；未删除容器或卷。");
  }
  await stopQuickstartProcesses();
  if (containers.length) docker(["rm", "-f", ...containers]);
  if (volumes.length) docker(["volume", "rm", ...volumes]);
  const remainingContainers = docker([
    "ps",
    "-aq",
    "--filter",
    projectLabel,
    "--filter",
    ownerFilter,
  ]);
  const remainingVolumes = docker([
    "volume",
    "ls",
    "-q",
    "--filter",
    projectLabel,
    "--filter",
    ownerFilter,
  ]);
  if (remainingContainers.length || remainingVolumes.length)
    throw new Error("仍有标记资源未删除。");
  console.log(
    `已删除 ${containers.length} 个本次标记容器和 ${volumes.length} 个本次标记卷；其他资源未触碰。`,
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
