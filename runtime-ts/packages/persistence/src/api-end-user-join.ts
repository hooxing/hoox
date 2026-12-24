/**
 * 终端用户没有账号资料，它的运行落在它自己的个人空间里，按空间取接入方传来的标识。
 * 只在运行没有账号资料时关联；查询里 `directory` 指 `admin_run_directory`。
 * api_end_users 的行级策略只放管理员，其他角色仍得到空值。
 */
export function apiEndUserJoin(tenantId: string): string {
  return `LEFT JOIN api_end_users api_user ON api_user.personal_tenant_id=${tenantId}
      AND directory.user_email IS NULL AND directory.user_display_name IS NULL`;
}
