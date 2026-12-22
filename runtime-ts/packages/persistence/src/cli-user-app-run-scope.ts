import type { CliRunAccess } from "@hoox/admin-control";
import type { EvaluationSql } from "./pg-evaluation-deadline.js";

export async function setCliRunAccess(client: EvaluationSql, access: CliRunAccess | undefined) {
  if (access?.kind === "user-app")
    await client.query("SELECT set_config('app.cli_user_app_token_id',$1,true)", [access.tokenId]);
}

/** 只使用仓储固定的列引用，Run 和租户始终一起匹配。 */
export function cliRunAccessPredicate(
  access: CliRunAccess | undefined,
  tenant: string,
  run: string,
) {
  if (access === undefined) return "";
  if (access.kind === "workspace")
    return `AND NOT EXISTS (SELECT 1 FROM admin_user_app_run_origins origin
          WHERE origin.tenant_id=${tenant} AND origin.run_id=${run})`;
  return `AND EXISTS (SELECT 1 FROM admin_cli_user_app_runs allowed
        WHERE allowed.tenant_id=${tenant} AND allowed.run_id=${run})`;
}
