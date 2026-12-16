import { describe, expect, it } from "vitest";
import { mainPushProof } from "../scripts/ci-pr-proof.mjs";

const repository = "example/hoox";
const [sha, before, head, tested, tree] = ["a", "b", "c", "d", "e"].map((ch) => ch.repeat(40)) as [
  string,
  string,
  string,
  string,
  string,
];
const env = {
  GITHUB_EVENT_NAME: "push",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY: repository,
  GITHUB_SHA: sha,
  CI_PUSH_BEFORE: before,
};
const ref = "refs/pull/42/merge";
function data() {
  const repo = { full_name: repository };
  const pr = {
    number: 42,
    merged_at: "2026-01-01T00:01:00Z",
    merge_commit_sha: sha,
    base: { ref: "main", repo },
    head: { ref: "branch", repo, sha: head },
  };
  const run = {
    id: 91,
    run_attempt: 1,
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion: "success",
    event: "pull_request",
    head_sha: head,
    head_branch: "branch",
    repository: repo,
    head_repository: repo,
    updated_at: "2026-01-01T00:00:00Z",
    referenced_workflows: [
      {
        path: `${repository}/.github/workflows/ci-tested-revision.yml@${tested}`,
        ref,
        sha: tested,
      },
    ],
  };
  const jobs = [
    "变更路径分类",
    "工程构建与测试",
    "工程基线校验",
    "M4 开发黑盒（Linux PostgreSQL）",
    "进程骨架（ubuntu-latest）",
    "进程骨架（windows-latest）",
    "PostgreSQL 集成套件（foundation）",
    "PostgreSQL 集成套件（core-remaining）",
    "PR 实测版本 / 核对实测提交",
    "开发者快速上手（Compose E2E）",
    "M4 PostgreSQL（agent）",
    "M4 PostgreSQL（platform）",
    "M4 PostgreSQL（worker）",
  ].map((name) => ({ name, status: "completed", conclusion: "success" }));
  const actual = { sha: tested, tree: { sha: tree }, parents: [{ sha: before }, { sha: head }] };
  const merged = { sha, tree: { sha: tree }, parents: [{ sha: before }] };
  const responses: Record<string, unknown> = {
    [`commits/${sha}/pulls?per_page=2`]: [pr],
    [`git/commits/${sha}`]: merged,
    [`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`]: {
      workflow_runs: [run],
    },
    "actions/runs/91/attempts/1/jobs?per_page=100": { jobs, total_count: jobs.length },
    [`git/commits/${tested}`]: actual,
  };
  return { pr, run, actual, merged, jobs, responses, get: async (path: string) => responses[path] };
}

describe("main 合并提交的 PR 检查证明", () => {
  it("只复用已在合成提交上通过的检查，缺少的可选门禁重新执行", async () => {
    const d = data();
    expect(await mainPushProof(env, d.get)).toEqual({
      runId: 91,
      pull: 42,
      tested,
      tree,
      missing: { quickstart: false, browser: true, macos_process: true },
    });
  });
  const invalid: Array<[string, (d: ReturnType<typeof data>) => void]> = [
    [
      "代码树不同",
      (d) => {
        d.actual.tree.sha = before;
      },
    ],
    [
      "错误 base 双亲",
      (d) => {
        d.actual.parents[0]!.sha = head;
      },
    ],
    [
      "错误 head 双亲",
      (d) => {
        d.actual.parents[1]!.sha = before;
      },
    ],
    [
      "批量 push",
      (d) => {
        d.merged.parents[0]!.sha = head;
      },
    ],
    [
      "fork 来源",
      (d) => {
        d.pr.head.repo = { full_name: "fork/hoox" };
      },
    ],
    [
      "fork 运行",
      (d) => {
        d.run.head_repository = { full_name: "fork/hoox" };
      },
    ],
    [
      "事件不是 PR",
      (d) => {
        d.run.event = "push";
      },
    ],
    [
      "缺少 GitHub 运行证明",
      (d) => {
        d.run.referenced_workflows = [];
      },
    ],
    [
      "证明绑定其他 ref",
      (d) => {
        d.run.referenced_workflows[0]!.ref = "refs/heads/main";
      },
    ],
    [
      "使用 PR head 作实测 SHA",
      (d) => {
        d.run.referenced_workflows[0]!.sha = head;
      },
    ],
    [
      "必需检查跳过",
      (d) => {
        d.jobs[1]!.conclusion = "skipped";
      },
    ],
    [
      "分片跳过",
      (d) => {
        d.jobs.at(-1)!.conclusion = "skipped";
      },
    ],
    [
      "检查取消",
      (d) => {
        d.jobs[1]!.conclusion = "cancelled";
      },
    ],
    [
      "缺少作业",
      (d) => {
        d.jobs.pop();
      },
    ],
    [
      "不是成功运行",
      (d) => {
        d.run.conclusion = "failure";
      },
    ],
    [
      "合并后重跑",
      (d) => {
        d.run.run_attempt = 2;
      },
    ],
    [
      "合并后完成",
      (d) => {
        d.run.updated_at = "2026-01-02T00:00:00Z";
      },
    ],
    [
      "直推不关联合并 PR",
      (d) => {
        d.responses[`commits/${sha}/pulls?per_page=2`] = [];
      },
    ],
  ];
  it.each(invalid)("%s 时完整重跑", async (_name, mutate) => {
    const d = data();
    mutate(d);
    expect(await mainPushProof(env, d.get)).toBeUndefined();
  });
  it.each(["ubuntu-latest", "windows-latest"])(
    "%s 的进程骨架缺少成功结果时完整重跑",
    async (os) => {
      const d = data();
      const name = `进程骨架（${os}）`;
      const rest = d.jobs.filter((job) => job.name !== name);
      for (const jobs of [rest, [...rest, { name, status: "completed", conclusion: "skipped" }]]) {
        d.responses["actions/runs/91/attempts/1/jobs?per_page=100"] = {
          jobs,
          total_count: jobs.length,
        };
        expect(await mainPushProof(env, d.get)).toBeUndefined();
      }
    },
  );
  it("API 出错或缺少权限时完整重跑", async () => {
    expect(
      await mainPushProof(env, async () => {
        throw new Error("HTTP 403");
      }),
    ).toBeUndefined();
  });
  it.each(["pull_request", "schedule", "workflow_dispatch"])("%s 不查询复用依据", async (event) => {
    let requests = 0;
    expect(
      await mainPushProof({ ...env, GITHUB_EVENT_NAME: event }, async () => {
        requests++;
      }),
    ).toBeUndefined();
    expect(requests).toBe(0);
  });
});
