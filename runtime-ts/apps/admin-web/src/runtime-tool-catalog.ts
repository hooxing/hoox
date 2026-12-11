import { RUNTIME_TOOL_CATALOG, type RuntimeToolName } from "@hoox/protocol";
import { type AdminMessageKey, type AdminTranslate, zh } from "./i18n/copy.js";

const labels = {
  exec_command: ["toolExecCommand", "toolExecCommandDescription"],
  read: ["toolRead", "toolReadDescription"],
  edit: ["toolEdit", "toolEditDescription"],
  write: ["toolWrite", "toolWriteDescription"],
  skill: ["toolSkill", "toolSkillDescription"],
  todo_write: ["toolTodoWrite", "toolTodoWriteDescription"],
  deliver_file: ["toolDeliverFile", "toolDeliverFileDescription"],
  automation_update: ["toolAutomationUpdate", "toolAutomationUpdateDescription"],
  spawn_agent: ["toolSpawnAgent", "toolSpawnAgentDescription"],
  send_message: ["toolSendMessage", "toolSendMessageDescription"],
  followup_task: ["toolFollowupTask", "toolFollowupTaskDescription"],
  wait_agent: ["toolWaitAgent", "toolWaitAgentDescription"],
  interrupt_agent: ["toolInterruptAgent", "toolInterruptAgentDescription"],
  list_agents: ["toolListAgents", "toolListAgentsDescription"],
} satisfies Record<RuntimeToolName, readonly [AdminMessageKey, AdminMessageKey]>;

export function adminRuntimeTools(t: AdminTranslate = zh) {
  return RUNTIME_TOOL_CATALOG.map((tool) => ({
    ...tool,
    label: t(labels[tool.name][0]),
    description: t(labels[tool.name][1]),
  }));
}
