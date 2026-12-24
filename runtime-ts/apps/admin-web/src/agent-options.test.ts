import { createTranslator } from "@hoox/ui-theme/locale";
import { describe, expect, it } from "vitest";
import {
  agentOptionLabel,
  historyAgentOptions,
  selectableAgentOptions,
  toAgentOption,
} from "./agent-options.js";
import { type AdminTranslate, zh } from "./i18n/copy.js";
import { en } from "./i18n/en.js";

const english = createTranslator(en, "en") as AdminTranslate;

const option = (id: string, status: "draft" | "published" | "disabled" | "revoked") =>
  toAgentOption({ definition: { id, status } } as never, id);

const options = [
  option("old", "disabled"),
  option("live", "published"),
  option("gone", "revoked"),
  option("wip", "draft"),
];

describe("后台 Agent 下拉", () => {
  it("运行与配置的下拉不列停用和撤销的 Agent，已选中的保留", () => {
    expect(selectableAgentOptions(options).map((item) => item.id)).toEqual(["live", "wip"]);
    expect(selectableAgentOptions(options, ["old"]).map((item) => item.id)).toEqual([
      "old",
      "live",
      "wip",
    ]);
  });

  it("历史记录筛选保留全部，停用和撤销的标注状态并排在后面", () => {
    const listed = historyAgentOptions(options);
    expect(listed.map((item) => agentOptionLabel(item, zh))).toEqual([
      "live",
      "wip",
      "old（已停用）",
      "gone（已撤销）",
    ]);
    expect(listed.map((item) => agentOptionLabel(item, english))).toEqual([
      "live",
      "wip",
      "old (Disabled)",
      "gone (Revoked)",
    ]);
  });
});
