import { describe, expect, it } from "vitest";
import { runtimeAccessPath } from "./migrations.js";

const m = (version: number, name: string) => ({ version, name });
const v43 = m(43, "bound_evaluation_gate_evidence");
const v44 = m(44, "evaluation_result_projections");
const v45 = m(45, "evaluation_evidence_attempt");
const v46 = m(46, "skill_license_optional");
const v47 = m(47, "agent_revision_creator_names");
const v48 = m(48, "agent_creator_display_name_acl");
const v49 = m(49, "p2_evaluation_result_artifacts");
const v50 = m(50, "p2_remove_evaluation_publication_gate");
const v51 = m(51, "p2_audited_evaluation_details");
const v52 = m(52, "retire_evaluation_gate_bindings");
const all = [v43, v44, v45, v46, v47, v48, v49, v50];

describe("迁移运行器的运行时 ACL 处理路径", () => {
  it.each([
    ["0044 与 0045 同批待执行", { migrations: all, pending: [v44, v45] }, "verify"],
    ["仅 0045 待执行（已有 0044）", { migrations: all, pending: [v45] }, "verify"],
    ["仅 0044 待执行（0045 尚未加入目录）", { migrations: [v43, v44], pending: [v44] }, "verify"],
    ["0046-0050 同批待执行", { migrations: all, pending: [v46, v47, v48, v49, v50] }, "verify"],
    ["仅 0050 待执行（0049 已应用）", { migrations: all, pending: [v50] }, "verify"],
    ["仅 0051 待执行（0050 已应用）", { migrations: [...all, v51], pending: [v51] }, "verify"],
    ["仅 0052 待执行（0051 已应用）", { migrations: [...all, v51, v52], pending: [v52] }, "verify"],
    ["无待执行迁移，最新为 0050", { migrations: all, pending: [] }, "verify"],
    ["全新建库：43 与 0044-0050 同批", { migrations: all, pending: all }, "bootstrap"],
    [
      "待执行包含集合外的 43",
      { migrations: all, pending: [v43, v44, v45, v46, v47, v48] },
      "bootstrap",
    ],
    [
      "最新迁移为集合外的 50",
      { migrations: [...all, m(50, "future_change")], pending: [m(50, "future_change")] },
      "bootstrap",
    ],
    [
      "待执行 0044-0049 以外的新迁移",
      {
        migrations: [...all, m(50, "future_change")],
        pending: [v44, v45, v46, v47, v48, v49, m(50, "future_change")],
      },
      "bootstrap",
    ],
    [
      "最新为 0050 但版本名不符",
      { migrations: [v43, m(50, "renamed")], pending: [m(50, "renamed")] },
      "bootstrap",
    ],
    [
      "外部迁移目录，即使组合合法",
      { migrations: all, pending: [v44, v45], customDirectory: true },
      "bootstrap",
    ],
    ["目录为空", { migrations: [], pending: [] }, "bootstrap"],
  ])("%s → 选择对应路径", (_name, input, expected) => {
    expect(runtimeAccessPath({ customDirectory: false, ...input })).toBe(expected);
  });
});
