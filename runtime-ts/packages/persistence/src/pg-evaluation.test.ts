import { describe, expect, it, vi } from "vitest";
import { PgEvaluationRepository } from "./pg-evaluation.js";

function repositoryForRole(role: "admin" | "operator") {
  const query = vi.fn(async (statement: string) => {
    if (statement.includes("SELECT role"))
      return { rows: [{ role, account_status: "active" }], rowCount: 1 };
    if (statement.includes("SELECT EXISTS")) return { rows: [{ allowed: role === "admin" }] };
    if (statement.includes("FROM agent_evaluation_runs b JOIN agent_revisions"))
      return {
        rows: [
          {
            id: "batch",
            status: "completed",
            total_cases: 1,
            passed_cases: 1,
            failed_cases: 0,
            created_at: new Date(0),
          },
        ],
      };
    if (statement === "SELECT * FROM admin_evaluation_cell")
      return {
        rows: [
          {
            actor_content_access: role === "admin",
            is_imported: true,
            case_name: "评分",
            assertion_kinds: ["model_score"],
            run_id: null,
          },
        ],
      };
    if (statement.includes("FROM agent_evaluation_results r"))
      return {
        rows: [
          { outcome: "passed", score: "0.9", assertion_results: [{ passed: true, score: 0.9 }] },
        ],
      };
    if (statement.includes("FROM admin_evaluation_cell_snapshot"))
      return { rows: [{ case_name: "评分", assertions: [], attachments: [], input_text: "" }] };
    if (statement.includes("FROM agent_evaluation_model_review_results"))
      return { rows: [{ assertionIndex: 0, reason: "正文派生的评分理由" }] };
    if (statement.includes("SELECT body_access"))
      return { rows: [{ body_access: role === "admin" }] };
    return { rows: [], rowCount: 0 };
  });
  const client = {
    query,
    release: vi.fn(),
  };
  const pool = { connect: vi.fn(async () => client) };
  return new PgEvaluationRepository(pool as never);
}

describe("评测结果正文权限投影", () => {
  const path = { suiteId: "suite", batchId: "batch", caseId: "case" };
  it("operator 保留分数与结论，但不会收到评分理由", async () => {
    const detail = await repositoryForRole("operator").getBatchCase("operator-user", path);
    expect(detail).toMatchObject({ outcome: "passed", score: 0.9, contentAccess: false });
    expect(detail).not.toHaveProperty("content");
    expect(JSON.stringify(detail)).not.toContain("正文派生的评分理由");
  });
  it("admin 可读取评分理由", async () => {
    const detail = await repositoryForRole("admin").getBatchCase("admin-user", path);
    expect(detail).toMatchObject({
      contentAccess: true,
      content: { explanations: [{ reason: "正文派生的评分理由" }] },
    });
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
