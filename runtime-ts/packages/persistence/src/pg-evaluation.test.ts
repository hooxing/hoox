import { describe, expect, it, vi } from "vitest";
import { PgEvaluationRepository } from "./pg-evaluation.js";

function repositoryForRole(role: "admin" | "operator") {
  const query = vi.fn(async (statement: string) => {
    if (statement.includes("SELECT role"))
      return { rows: [{ role, account_status: "active" }], rowCount: 1 };
    if (statement.includes("SELECT EXISTS")) return { rows: [{ allowed: role === "admin" }] };
    if (statement.includes("SELECT run.id"))
      return {
        rows: [
          {
            id: "batch",
            definition_id: "agent",
            suite_id: "suite",
            revision_id: "revision",
            status: "completed",
            max_concurrency: 1,
            total_cases: 1,
            passed_cases: 1,
            failed_cases: 0,
            unknown_cases: 0,
            created_at: new Date(0),
            cancelled_cases: 0,
          },
        ],
        rowCount: 1,
      };
    if (statement.includes("SELECT job.case_id"))
      return {
        rows: [
          {
            case_id: "case",
            evaluation_run_id: "batch",
            case_name: "评分",
            outcome: "passed",
            run_id: "run",
            tenant_id: "tenant",
            assertion_results: [{ passed: true }],
            score: "0.9",
            actor_content_access: role === "admin",
            reason: role === "admin" ? "正文派生的评分理由" : null,
          },
        ],
        rowCount: 1,
      };
    return { rows: [], rowCount: 0 };
  });
  const client = {
    query,
    release: vi.fn(),
  };
  const pool = { connect: vi.fn(async () => client) };
  return { repo: new PgEvaluationRepository(pool as never), query };
}

describe("评测结果正文权限投影", () => {
  it("operator 保留分数与结论，但不会收到评分理由", async () => {
    const { repo } = repositoryForRole("operator");
    const detail = await repo.readRun("operator-user", "agent", "batch");
    expect(detail?.results[0]).toMatchObject({ outcome: "passed", score: 0.9 });
    expect(detail?.results[0]).not.toHaveProperty("reason");
  });

  it("admin 可读取评分理由", async () => {
    const { repo } = repositoryForRole("admin");
    expect((await repo.readRun("admin-user", "agent", "batch"))?.results[0]?.reason).toBe(
      "正文派生的评分理由",
    );
  });
});

// 截止时间是单调时钟上的绝对值；池等待和语句启动不能分别获得一次完整预算。
it("评测取证在截止后不获取连接，也不开始下一条业务查询", async () => {
  const { withEvaluationDeadline } = await import("./pg-evaluation-deadline.js");
  const now = vi.spyOn(performance, "now").mockReturnValue(10);
  const query = vi.fn(async (text: string) => {
    if (text.includes("statement_timeout")) now.mockReturnValue(101);
    return { rows: [], rowCount: 0 };
  });
  const connect = vi.fn(async () => ({ query, release: vi.fn() }));
  const run = (until: number) =>
    withEvaluationDeadline({ connect } as never, until, (client) => client.query("SELECT 12345"));
  try {
    expect(() => run(9)).toThrow("evaluation_deadline_exceeded");
    expect(connect).not.toHaveBeenCalled();
    await expect(run(100)).rejects.toThrow("evaluation_deadline_exceeded");
    expect(query.mock.calls.some(([text]) => text === "SELECT 12345")).toBe(false);
  } finally {
    now.mockRestore();
  }
});
