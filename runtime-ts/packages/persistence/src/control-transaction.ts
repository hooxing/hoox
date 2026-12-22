import type { Pool, PoolClient } from "pg";
import type { ControlOperatorRole } from "@hoox/admin-control";
import { withTransaction } from "./postgres.js";

// 批量导入由外层统一提交；复用连接时仍设置操作人，保持与单项保存相同的 RLS 边界。
export async function withControlTransaction<T>(
  database: Pool | PoolClient,
  userId: string,
  operation: (client: PoolClient) => Promise<T>,
  options: {
    readonly readOnly?: boolean;
    readonly isolationLevel?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
  } = {},
): Promise<T> {
  const run = async (client: PoolClient) => {
    await client.query("SELECT set_config('app.user_id',$1,true)", [userId]);
    return operation(client);
  };
  return "release" in database ? run(database) : withTransaction(database, run, options);
}

export function resolveControlOperatorRole(database: Pool | PoolClient, userId: string) {
  return withControlTransaction(
    database,
    userId,
    async (client) => {
      const result = await client.query<{ readonly role: ControlOperatorRole }>(
        `SELECT operator.role FROM platform_control_operators operator
         LEFT JOIN user_accounts account ON account.user_id=operator.user_id
        WHERE operator.user_id=$1 AND operator.status='active'
          AND (account.user_id IS NULL OR account.status='active')`,
        [userId],
      );
      return result.rows[0]?.role;
    },
    { readOnly: true },
  );
}
