import { describe, expect, it } from "vitest";
import { mainPushOidcProof, mainPushProof } from "../scripts/ci-pr-proof.mjs";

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
      missing: { quickstart: false, browser: true },
    });
  });
  it.each(["macOS", "macOS / 进程骨架（macos-latest）"])(
    "PR 路径门禁跳过 %s 时仍可复用其他通过的检查",
    async (name) => {
      const d = data();
      const jobs = [...d.jobs, { name, status: "completed", conclusion: "skipped" }];
      d.responses["actions/runs/91/attempts/1/jobs?per_page=100"] = {
        jobs,
        total_count: jobs.length,
      };
      expect((await mainPushProof(env, d.get))?.missing).toEqual({
        quickstart: false,
        browser: true,
      });
    },
  );
  it.each(["success", "skipped", "missing", "failure", "cancelled"])(
    "浏览器汇总已通过但分片状态为 %s 时核对复用结果",
    async (conclusion) => {
      const d = data();
      const names = [
        "用户端浏览器测试（1/2）",
        "用户端浏览器测试（2/2）",
        "管理后台浏览器测试（1/2）",
        "管理后台浏览器测试（2/2）",
      ];
      const jobs = [
        ...d.jobs,
        { name: "Chromium 文件预览浏览器测试", status: "completed", conclusion: "success" },
        ...names.flatMap((name, i) => {
          const result = i === 0 ? conclusion : "success";
          if (result === "missing") return [];
          return [
            {
              name: result === "skipped" ? name : `${name} / 运行 Playwright`,
              status: "completed",
              conclusion: result,
            },
          ];
        }),
      ];
      d.responses["actions/runs/91/attempts/1/jobs?per_page=100"] = {
        jobs,
        total_count: jobs.length,
      };
      const proof = await mainPushProof(env, d.get);
      if (conclusion === "failure" || conclusion === "cancelled") {
        expect(proof).toBeUndefined();
      } else {
        expect(proof?.missing).toEqual({ quickstart: false, browser: conclusion !== "success" });
      }
    },
  );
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

describe("main 合并提交的 OIDC 登录证明", () => {
  function oidcData() {
    const d = data();
    const run = { ...d.run, path: ".github/workflows/custom-oidc-e2e.yml" };
    const login = {
      name: "真实 Keycloak OIDC 登录端到端测试",
      status: "completed",
      conclusion: "success",
    };
    const jobs = [
      { name: "OIDC 实测版本 / 核对实测提交", status: "completed", conclusion: "success" },
      {
        name: "Keycloak OIDC 登录与安全边界",
        status: "completed",
        conclusion: "success",
        steps: [login],
      },
    ];
    d.responses[
      `actions/workflows/custom-oidc-e2e.yml/runs?event=pull_request&head_sha=${head}&per_page=1`
    ] = {
      workflow_runs: [run],
    };
    d.responses["actions/runs/91/attempts/1/jobs?per_page=100"] = {
      jobs,
      total_count: jobs.length,
    };
    return { ...d, run, jobs, login };
  }

  it("复用同一代码树的 PR 真实登录结果", async () => {
    expect(await mainPushOidcProof(env, oidcData().get)).toEqual({
      runId: 91,
      pull: 42,
      tested,
      tree,
    });
  });

  function invalid(label: string, alter: (d: ReturnType<typeof oidcData>) => void) {
    it(`${label}时重新执行真实登录`, async () => {
      const d = oidcData();
      alter(d);
      expect(await mainPushOidcProof(env, d.get)).toBeUndefined();
    });
  }

  invalid("仅有普通 CI 结果", (d) => {
    d.run.path = ".github/workflows/ci.yml";
  });
  invalid("未记录实测合成提交", (d) => {
    d.run.referenced_workflows = [];
  });
  invalid("证明属于其他 PR", (d) => {
    d.run.referenced_workflows[0]!.ref = "refs/pull/43/merge";
  });
  invalid("实测合成提交的 base 不同", (d) => {
    d.actual.parents[0]!.sha = head;
  });
  invalid("实测合成提交的 head 不同", (d) => {
    d.actual.parents[1]!.sha = before;
  });
  invalid("实测代码树不同", (d) => {
    d.actual.tree.sha = before;
  });
  invalid("登录作业失效", (d) => {
    d.jobs[1]!.conclusion = "failure";
  });
  invalid("真实登录步骤缺失", (d) => {
    d.jobs[1]!.steps = [];
  });
  invalid("真实登录步骤重复", (d) => {
    d.jobs[1]!.steps = [d.login, d.login];
  });
  invalid("真实登录步骤跳过", (d) => {
    d.login.conclusion = "skipped";
  });
  invalid("真实登录步骤失败", (d) => {
    d.login.conclusion = "failure";
  });

  it.each(["pull_request", "schedule", "workflow_dispatch"])("%s 保留真实登录", async (event) => {
    let requests = 0;
    const proof = await mainPushOidcProof({ ...env, GITHUB_EVENT_NAME: event }, async () => {
      requests++;
    });
    expect(proof).toBeUndefined();
    expect(requests).toBe(0);
  });
});
