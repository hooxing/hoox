/** Agent 详情页进页时要读的权限、版本历史和版本内容；不是这些请求时返回 undefined。 */
export function agentDetailMock(
  path: string,
  definitionId: string,
  displayName: string,
  revision: number,
): unknown {
  if (path === "/v1/admin/control/agent-access")
    return { canRead: true, canWrite: true, canPublish: true };
  const base = `/v1/admin/control/agent-definitions/${definitionId}/revisions`;
  if (path !== base && !path.startsWith(`${base}/`)) return undefined;
  const date = "2026-12-10T02:00:00.000Z";
  const id = `rev_${revision}`;
  const metadata = {
    id,
    definitionId,
    revision,
    status: "published",
    createdAt: date,
    createdBy: "u_admin",
    createdByDisplayName: "林致远",
    digest: "a".repeat(64),
    versionNotes: "",
  };
  if (path === base)
    return {
      definition: {
        id: definitionId,
        status: "published",
        generation: 1,
        currentRevisionId: id,
        createdAt: date,
        updatedAt: date,
      },
      items: [{ ...metadata, displayName, hasEvaluations: false }],
    };
  return {
    ...metadata,
    content: {
      displayName,
      description: "处理调运与客诉。",
      operatorInstructions: "按证据作答。",
      welcomeMessage: "",
      suggestedQuestions: [],
      model: { mode: "platform_default" },
      tools: { mode: "platform_default" },
      skillVersions: [],
      includeTenantSkills: true,
      sandboxIdleAction: "pause",
      memory: { mode: "platform_default" },
    },
  };
}
