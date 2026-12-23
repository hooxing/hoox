import { adminOperations, CLI_DELEGATED_SCOPES, type CliDelegatedScope } from "@hoox/protocol";
import type { HooxAdminClient } from "@hoox/sdk/admin";
import { record } from "./client.js";

// 与网页授权页上的选项名称一致，测试对照后台文案。
export const delegatedGrantLabels: Readonly<Record<CliDelegatedScope, string>> = {
  "external-tools:write": "注册、探测并发布平台 MCP 工具",
  "skill:publish": "发布平台 Skill",
  "model-providers:write": "创建模型供应商草稿并探测连接",
  "user-app:write": "修改用户端设置并申请入口切换",
  "user-app-runs:read": "查看和筛查所管理 Agent 的终端用户真实对话（含原文和轨迹）",
  "validation-artifacts:read": "下载本人个人空间里试跑和评测交付的文件（不含真实用户对话里的文件）",
};
export const workflowGrantLabel = "管理个人空间中的 Agent 版本、试运行、评测、筛查和真实运行原文";
export const writeGrantLabel = "Agent 配置写入（包含读取）";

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
  try {
    const access = await read(client, "getAgentAccess");
    const personal = access.workspaceId !== undefined;
    if (delegated) {
      const label = delegatedGrantLabels[delegated];
      // 附加授权只发给个人空间登录。
      if (!personal) return [workflowGrantLabel, label];
      if (Array.isArray(access.delegatedScopes))
        return access.delegatedScopes.includes(delegated) ? [] : [label];
      // 字段省略可能是一项都没勾，也可能账号已不是管理员；后者读不了空间目录。
      await read(client, "listWorkspaces");
      return [label];
    }
    if (permission === "agent-config:write" && access.canWrite === false) return [writeGrantLabel];
    if (!personal && workflowPermissions.has(permission)) return [workflowGrantLabel];
    return [];
  } catch {
    return [];
  }
}
