import { adminOperations, CLI_DELEGATED_SCOPES } from "@hoox/protocol";
import type { HooxAdminClient } from "@hoox/sdk/admin";
import { record } from "./client.js";
import { messages } from "./i18n/index.js";

const workflowPermissions: ReadonlySet<string> = new Set([
  "agent:publish",
  "catalog:read",
  "workspace:read",
  "evaluations:read",
  "evaluations:write",
  "evaluations:run",
  "run:content",
  "screening:read",
  "screening:run",
]);

async function read(client: HooxAdminClient, operation: "getAgentAccess" | "listWorkspaces") {
  return record(
    record(await client.request(operation, { signal: AbortSignal.timeout(15_000) } as never)).data,
  );
}

/**
 * 403 后判断是否因为本次登录少勾了授权项，返回缺的选项名称。
 * 只看凭据自身的授权和操作所需权限，不涉及目标对象；无法确定时返回空数组。
 */
export async function missingGrants(
  client: HooxAdminClient,
  operation: keyof typeof adminOperations,
): Promise<string[]> {
  const permission: string = adminOperations[operation]?.permission ?? "";
  const delegated = CLI_DELEGATED_SCOPES.find((scope) => scope === permission);
  // 选项名称与网页授权页一致，测试对照后台中英文案。
  const { delegated: labels, workflow, write } = messages().grants;
  try {
    const access = await read(client, "getAgentAccess");
    const personal = access.workspaceId !== undefined;
    if (delegated) {
      const label = labels[delegated];
      // 附加授权只发给个人空间登录。
      if (!personal) return [workflow, label];
      if (Array.isArray(access.delegatedScopes))
        return access.delegatedScopes.includes(delegated) ? [] : [label];
      // 字段省略可能是一项都没勾，也可能账号已不是管理员；后者读不了空间目录。
      await read(client, "listWorkspaces");
      return [label];
    }
    if (permission === "agent-config:write" && access.canWrite === false) return [write];
    if (!personal && workflowPermissions.has(permission)) return [workflow];
    return [];
  } catch {
    return [];
  }
}
