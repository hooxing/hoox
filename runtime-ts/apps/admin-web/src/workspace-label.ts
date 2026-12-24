import type { AdminTranslate } from "./i18n/copy.js";
import type { IntegrationTenantDto } from "./integration-api.js";

/** 由空间 ID 派生的短代号：稳定、可区分，但不暴露 ID 本身。 */
function workspaceCode(tenantId: string): string {
  let hash = 0x811c9dc5;
  for (const char of tenantId) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6).toUpperCase();
}

/** 运营指标行的空间名称。 */
export function metricWorkspaceName(
  row: {
    readonly tenantId: string;
    readonly tenantName?: string | null | undefined;
    readonly tenantKind?: "team" | "personal" | "api_user" | "removed" | undefined;
    readonly tenantOwner?: string | undefined;
  },
  t: AdminTranslate,
): string {
  if (row.tenantKind === "removed") return t("removedWorkspace");
  if (row.tenantKind === "api_user" && row.tenantOwner)
    return t("apiUserWorkspace", row.tenantOwner);
  if (row.tenantKind === "personal")
    return row.tenantOwner
      ? t("ownedPersonalWorkspace", row.tenantOwner)
      : t("unnamedPersonalWorkspace", workspaceCode(row.tenantId));
  return row.tenantName || t("workspaceNameUnavailable");
}

/** 运行发起人的叫法；API 终端用户没有账号资料，显示接入方传来的标识。 */
export function runUserName(
  run:
    | {
        readonly userDisplayName?: string | undefined;
        readonly userSource?: "api_mapping" | undefined;
      }
    | undefined,
  t: AdminTranslate,
): string | undefined {
  const name = run?.userDisplayName;
  return name && run?.userSource === "api_mapping" ? t("apiUserWorkspace", name) : name;
}

/** 标签同时带姓名和邮箱，下拉框按标签搜索时两者都能命中。 */
export function workspaceName(tenant: IntegrationTenantDto | undefined, t: AdminTranslate): string {
  if (!tenant) return t("unknownWorkspace");
  const name = tenant.displayName.trim();
  if (tenant.kind === "personal") {
    const owner = tenant.ownerName?.trim();
    if (owner) return owner === name ? owner : t("workspaceOwnerWithEmail", owner, name);
    if (tenant.apiUserId) return t("apiUserWorkspace", tenant.apiUserId);
    // 没有邮箱和姓名时服务端返回空名称，由界面按语言生成可区分的叫法。
    if (!name) return t("unnamedPersonalWorkspace", workspaceCode(tenant.tenantId));
  }
  return name && name !== tenant.tenantId ? name : t("unknownWorkspace");
}

/** 空间下拉共用：长邮箱和长团队名换行显示，不用省略号截掉。 */
export const workspacePopupClassNames = { popup: { root: "workspace-options" } };

/** 下拉选项；重名时追加短代号。 */
export function workspaceOptions(
  tenants: readonly IntegrationTenantDto[],
  t: AdminTranslate,
): { value: string; label: string; tenant: IntegrationTenantDto }[] {
  const names = tenants.map((tenant) => workspaceName(tenant, t));
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return tenants.map((tenant, index) => {
    const name = names[index] as string;
    return {
      value: tenant.tenantId,
      label: (counts.get(name) ?? 0) > 1 ? `${name} · ${workspaceCode(tenant.tenantId)}` : name,
      tenant,
    };
  });
}
