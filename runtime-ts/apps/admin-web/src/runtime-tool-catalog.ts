import { RUNTIME_TOOL_CATALOG } from "@hoox/protocol";

export const adminRuntimeTools = RUNTIME_TOOL_CATALOG.map((tool) =>
  tool.name === "list_agents" ? { ...tool, description: "查看本次运行的子任务。" } : tool,
);
