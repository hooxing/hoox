import type { AdminAgentDefinitionList } from "@hoox/protocol";
import type { AdminTranslate } from "./i18n/copy.js";

type AgentItem = AdminAgentDefinitionList["items"][number];

export interface AgentOption {
  readonly id: string;
  readonly name: string;
  /** 已停用或已撤销，不能再拿来运行。 */
  readonly unavailable?: "disabled" | "revoked" | undefined;
}

export function toAgentOption({ definition }: AgentItem, name: string): AgentOption {
  const { id, status } = definition;
  return {
    id,
    name,
    ...(status === "disabled" || status === "revoked" ? { unavailable: status } : {}),
  };
}

/** 下拉里的叫法：停用和撤销的带上状态。 */
export function agentOptionLabel(option: AgentOption, t: AdminTranslate): string {
  return option.unavailable
    ? t("agentOptionUnavailable", option.name, t(option.unavailable))
    : option.name;
}

/** 查历史记录的筛选：停用的不能拿掉，否则它的旧记录筛不出来，只排到后面。 */
export function historyAgentOptions(options: readonly AgentOption[]): AgentOption[] {
  return [...options].sort(
    (left, right) => Number(Boolean(left.unavailable)) - Number(Boolean(right.unavailable)),
  );
}

/** 用来运行或配置的下拉：不列停用和撤销的；已经选中的保留，名称不丢。 */
export function selectableAgentOptions(
  options: readonly AgentOption[],
  selected: readonly string[] = [],
): AgentOption[] {
  return options.filter((option) => !option.unavailable || selected.includes(option.id));
}
