import type { QueryResult, QueryResultRow } from "pg";
import { type Pool, withTransaction } from "./postgres.js";

export interface EvaluationSql {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<Row>>;
}

export function remainingEvaluationMs(deadline: number): number {
  const ms = Math.ceil(deadline - performance.now());
  if (ms <= 0) throw new Error("evaluation_deadline_exceeded");
  return ms;
}

export function withEvaluationDeadline<T>(
  pool: Pool,
  deadline: number,
  action: (sql: EvaluationSql) => Promise<T>,
  isolationLevel: "REPEATABLE READ" | "READ COMMITTED" = "READ COMMITTED",
): Promise<T> {
  // 获取连接和每条语句共享绝对期限，不能在池等待或前一条语句消耗预算后重新获得完整时限。
  return withTransaction(
    pool,
    (client) =>
      action({
        async query<Row extends QueryResultRow>(text: string, params?: unknown[]) {
          await client.query("SELECT set_config('statement_timeout',$1,true)", [
            String(remainingEvaluationMs(deadline)),
          ]);
          remainingEvaluationMs(deadline);
          return client.query<Row>(text, params);
        },
      }),
    { deadlineMs: remainingEvaluationMs(deadline), isolationLevel },
  );
}
