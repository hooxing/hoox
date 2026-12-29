import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// 仅在 main push 的已知单次合并上查找证明。公开 API 不携带凭据，限流或网络失败回到完整 CI。
const shaPattern = /^[a-f0-9]{40}$/u;
const optionals = {
  quickstart: "开发者快速上手（Compose E2E）",
  browser: "Chromium 文件预览浏览器测试",
};
const browserShards = ["用户端浏览器测试", "管理后台浏览器测试"].flatMap((suite) =>
  [1, 2].map((shard) => `${suite}（${shard}/2）`),
);
const browserShardChecks = browserShards.map((name) => `${name} / 运行 Playwright`);
const ciSkippable = [
  ...Object.values(optionals),
  ...browserShards,
  ...browserShardChecks,
  "macOS",
  "macOS / 进程骨架（macos-latest）",
];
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
const oidcJob = "Keycloak OIDC 登录与安全边界";
const oidcLogin = "真实 Keycloak OIDC 登录端到端测试";

async function verifiedPullRequest({ repository, sha, before, get, workflow, revisionJob }) {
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
    `actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&per_page=1`,
  );
  const run = list.workflow_runs[0];
  if (
    run?.path !== `.github/workflows/${workflow}` ||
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
  const optionalNames = workflow === "ci.yml" ? ciSkippable : [];
  if (
    byName.get(revisionJob)?.conclusion !== "success" ||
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
  if (used?.length !== 1) return;
  const tested = used[0].sha;
  if (!shaPattern.test(tested)) return;
  const merge = await get(`git/commits/${tested}`);
  // 代码树同时约束执行的场景脚本、工作流和本地复用工作流版本。
  if (
    merge.sha !== tested ||
    merge.parents.length !== 2 ||
    merge.parents[0].sha !== before ||
    merge.parents[1].sha !== head ||
    merge.tree?.sha !== merged.tree.sha
  )
    return;

  return { runId: run.id, pull: pr.number, tested, tree: merged.tree.sha, byName };
}

async function mainPushWorkflowProof(env, get, workflow, revisionJob) {
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main") return;
  try {
    return await verifiedPullRequest({
      repository: env.GITHUB_REPOSITORY,
      sha: env.GITHUB_SHA,
      before: env.CI_PUSH_BEFORE,
      get,
      workflow,
      revisionJob,
    });
  } catch {
    // 包括权限、限流、超时和响应格式异常。不得把缺少证据当作检查已通过。
    console.log("无法核对 PR 运行证据，本次执行完整 CI");
  }
}

export async function mainPushProof(env, get) {
  const result = await mainPushWorkflowProof(env, get, "ci.yml", "PR 实测版本 / 核对实测提交");
  if (!result) return;
  const { byName, ...proof } = result;
  if (mandatory.some((name) => byName.get(name)?.conclusion !== "success")) return;
  return {
    ...proof,
    missing: {
      quickstart: byName.get(optionals.quickstart)?.conclusion !== "success",
      browser: [optionals.browser, ...browserShardChecks].some(
        (name) => byName.get(name)?.conclusion !== "success",
      ),
    },
  };
}

export async function mainPushOidcProof(env, get) {
  const result = await mainPushWorkflowProof(
    env,
    get,
    "custom-oidc-e2e.yml",
    "OIDC 实测版本 / 核对实测提交",
  );
  if (!result) return;
  const { byName, ...proof } = result;
  const steps = byName.get(oidcJob)?.steps;
  if (!Array.isArray(steps)) return;
  const login = steps.filter((step) => step?.name === oidcLogin);
  if (login.length === 1 && login[0].status === "completed" && login[0].conclusion === "success") {
    return proof;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const signal = AbortSignal.timeout(15_000);
  const oidc = process.argv[2] === "--oidc";
  const resolveProof = oidc ? mainPushOidcProof : mainPushProof;
  const proof = await resolveProof(env, async (path) => {
    const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      signal,
    });
    if (!response.ok) throw new Error("读取 GitHub 运行证据失败");
    return response.json();
  });
  if (proof) {
    const outputs = { reuse: true, ...proof.missing };
    appendFileSync(
      env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    );
    const check = oidc ? "真实 OIDC 登录检查" : "CI";
    const audit = oidc ? "" : "生产依赖审计重新运行。";
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `复用 [PR #${proof.pull} 的 ${check}](https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${proof.runId})。实测合成提交 \`${proof.tested}\`，与 main 共享代码树 \`${proof.tree}\`。${audit}\n`,
    );
  } else {
    appendFileSync(env.GITHUB_OUTPUT, "reuse=false\n");
    console.log("本次不复用 PR 检查");
  }
}
