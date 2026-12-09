import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// 仅在 main push 的已知单次合并上查找证明。公开 API 不携带凭据，限流或网络失败回到完整 CI。
const shaPattern = /^[a-f0-9]{40}$/u;
const optionals = {
  quickstart: "开发者快速上手（Compose E2E）",
  macos_process: "进程骨架（macos-latest）",
  browser: "Chromium 文件预览浏览器测试",
};
const mandatory = [
  "变更路径分类",
  "工程构建与测试",
  "工程基线校验",
  "M4 开发黑盒（Linux PostgreSQL）",
  "M4 PostgreSQL（worker）",
  "M4 PostgreSQL（agent）",
  "M4 PostgreSQL（platform）",
  "进程骨架（ubuntu-latest）",
  "进程骨架（windows-latest）",
  "PostgreSQL 集成套件（foundation）",
  "PostgreSQL 集成套件（core-remaining）",
];

export async function verifiedPullRequest({ repository, sha, before, get }) {
  if (!shaPattern.test(sha) || !shaPattern.test(before)) return;
  const pulls = await get(`commits/${sha}/pulls?per_page=2`);
  if (pulls.length !== 1) return;
  const [pr] = pulls;
  const head = pr.head?.sha;
  if (
    !pr.merged_at ||
    pr.merge_commit_sha !== sha ||
    pr.base?.ref !== "main" ||
    [pr.base, pr.head].some((side) => side?.repo?.full_name !== repository) ||
    !shaPattern.test(head)
  )
    return;
  const merged = await get(`git/commits/${sha}`);
  if (merged.sha !== sha || merged.parents[0]?.sha !== before || !shaPattern.test(merged.tree?.sha))
    return;

  const list = await get(
    `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`,
  );
  const run = list.workflow_runs[0];
  if (
    run?.path !== ".github/workflows/ci.yml" ||
    run.event !== "pull_request" ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.head_sha !== head ||
    run.head_repository?.full_name !== repository ||
    run.repository?.full_name !== repository ||
    run.head_branch !== pr.head.ref ||
    !Number.isSafeInteger(run.id) ||
    run.run_attempt !== 1 ||
    !(Date.parse(run.updated_at) <= Date.parse(pr.merged_at))
  )
    return;

  const { jobs, total_count: count } = await get(
    `actions/runs/${run.id}/attempts/1/jobs?per_page=100`,
  );
  if (jobs.length !== count || new Set(jobs.map((job) => job.name)).size !== count) return;
  const byName = new Map(jobs.map((job) => [job.name, job]));
  if (mandatory.some((name) => byName.get(name)?.conclusion !== "success")) return;
  const optionalNames = Object.values(optionals);
  if (
    jobs.some(
      (job) =>
        job.status !== "completed" ||
        (job.conclusion !== "success" &&
          !(job.conclusion === "skipped" && optionalNames.includes(job.name))),
    )
  )
    return;
  // referenced_workflows 由 GitHub 记录调用时实际解析的 SHA，已合并 PR 的 merge ref 此后可能消失。
  const ref = `refs/pull/${pr.number}/merge`;
  const used = run.referenced_workflows?.filter(
    (workflow) =>
      workflow.path === `${repository}/.github/workflows/ci-tested-revision.yml@${workflow.sha}` &&
      workflow.ref === ref,
  );
  if (used?.length !== 1 || byName.get("PR 实测版本 / 核对实测提交")?.conclusion !== "success")
    return;
  const tested = used[0].sha;
  if (!shaPattern.test(tested)) return;
  const merge = await get(`git/commits/${tested}`);
  if (
    merge.sha !== tested ||
    merge.parents.length !== 2 ||
    merge.parents[0].sha !== before ||
    merge.parents[1].sha !== head ||
    merge.tree?.sha !== merged.tree.sha
  )
    return;

  return {
    runId: run.id,
    pull: pr.number,
    tested,
    tree: merged.tree.sha,
    missing: Object.fromEntries(
      Object.entries(optionals).map(([key, name]) => [
        key,
        byName.get(name)?.conclusion !== "success",
      ]),
    ),
  };
}

export async function mainPushProof(env, get) {
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main") return;
  try {
    return await verifiedPullRequest({
      repository: env.GITHUB_REPOSITORY,
      sha: env.GITHUB_SHA,
      before: env.CI_PUSH_BEFORE,
      get,
    });
  } catch {
    // 包括权限、限流、超时和响应格式异常。不得把缺少证据当作检查已通过。
    console.log("无法核对 PR 运行证据，本次执行完整 CI");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const signal = AbortSignal.timeout(15_000);
  const proof = await mainPushProof(env, async (path) => {
    const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      signal,
    });
    if (!response.ok) throw new Error("读取 GitHub 运行证据失败");
    return response.json();
  });
  if (proof) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `reuse=true\n${Object.entries(proof.missing)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n")}\n`,
    );
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `复用 [PR #${proof.pull} 的 CI](https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${proof.runId})。实测合成提交 \`${proof.tested}\`，与 main 共享代码树 \`${proof.tree}\`。生产依赖审计重新运行。\n`,
    );
  } else {
    appendFileSync(env.GITHUB_OUTPUT, "reuse=false\n");
    console.log("本次不复用 PR 检查");
  }
}
