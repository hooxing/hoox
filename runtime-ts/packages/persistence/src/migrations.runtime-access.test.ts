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
const v53 = m(53, "admin_published_skill_count");
const v54 = m(54, "admin_statistics_skill_rls");
const v75 = m(75, "canonical_remaining_receipts");
const v76 = m(76, "retire_thread_legacy_anchor_access");
const v77 = m(77, "public_branding_without_feature_echo");
const v78 = m(78, "retire_thread_legacy_anchor_role_grants");
const v79 = m(79, "drop_thread_continuity_legacy_schema");
const v80 = m(80, "agent_definition_restore");
const v81 = m(81, "scheduler_retention_directory");
const v82 = m(82, "scheduler_retention_heartbeats");
const v83 = m(83, "drop_orphan_resource_and_delivery_tables");
const v84 = m(84, "model_provider_protocols");
const v85 = m(85, "web_tools_configuration");
const v86 = m(86, "sandbox_browser_capability");
const v87 = m(87, "thread_sandbox_browser_policy_key");
const v88 = m(88, "model_cache_write_tokens");
const v89 = m(89, "worker_max_concurrent_runs_200");
const v93 = m(93, "run_screening_quota_acl");
const v94 = m(94, "run_screening_full_context");
const v95 = m(95, "run_screening_decision_snapshots");
const v102 = m(102, "cli_user_app_runs");
const v103 = m(103, "evaluation_attempt_evidence");
const v105 = m(105, "agent_publication_decisions");
const v106 = m(106, "admin_cli_idle_expiration");
const v107 = m(107, "admin_run_artifacts");
const v108 = m(108, "evaluation_permit_free_tools");
const v109 = m(109, "evaluation_trace_gaps");
const v110 = m(110, "admin_run_initiator");
const v111 = m(111, "run_screening_shared_settings");
const v112 = m(112, "thread_search_steer_authors");
const v113 = m(113, "user_display_preferences");
const v115 = m(115, "evaluation_replay_context");
const v116 = m(116, "run_model_call_failures");
const v117 = m(117, "registration_default");
const v118 = m(118, "run_trajectory_inline");
const v119 = m(119, "http_tool_registration");
const v120 = m(120, "aliyun_sandbox_provider");
const v121 = m(121, "thread_create_reconciliation");
const v127 = m(127, "evaluation_turns");
const v128 = m(128, "evaluation_turn_evidence");
const v129 = m(129, "agent_history_queries");
const base = [v43, v44, v45, v46, v47, v48, v49, v50, v51, v52];
const all = [...base, v53, v54];

describe("迁移运行器的运行时 ACL 处理路径", () => {
  it.each([
    ["0044 与 0045 同批待执行", { migrations: base, pending: [v44, v45] }, "verify"],
    ["仅 0045 待执行（已有 0044）", { migrations: base, pending: [v45] }, "verify"],
    ["仅 0044 待执行（0045 尚未加入目录）", { migrations: [v43, v44], pending: [v44] }, "verify"],
    ["0046-0050 同批待执行", { migrations: base, pending: [v46, v47, v48, v49, v50] }, "verify"],
    ["仅 0050 待执行（0049 已应用）", { migrations: base, pending: [v50] }, "verify"],
    ["仅 0051 待执行（0050 已应用）", { migrations: base, pending: [v51] }, "verify"],
    ["仅 0052 待执行（0051 已应用）", { migrations: base, pending: [v52] }, "verify"],
    ["仅 0053 待执行（0052 已应用）", { migrations: [...base, v53], pending: [v53] }, "verify"],
    ["仅 0054 待执行（0053 已应用）", { migrations: all, pending: [v54] }, "verify"],
    ["无待执行迁移，最新为 0054", { migrations: all, pending: [] }, "verify"],
    ["从 0075 升级并撤销旧 anchor 权限", { migrations: [v75, v76], pending: [v76] }, "verify"],
    ["品牌投影升级不触发 ACL 收敛", { migrations: [v76, v77], pending: [v77] }, "verify"],
    ["品牌投影重复部署只校验 ACL", { migrations: [v76, v77], pending: [] }, "verify"],
    [
      "退役表授权修复后只校验 ACL",
      { migrations: [v75, v76, v77, v78], pending: [v76, v77, v78] },
      "verify",
    ],
    ["遗留表迁移应用时收敛 ACL", { migrations: [v78, v79], pending: [v79] }, "bootstrap"],
    ["删除遗留表后重复部署只校验 ACL", { migrations: [v78, v79], pending: [] }, "verify"],
    ["恢复审计约束升级不触发全量 ACL 收敛", { migrations: [v79, v80], pending: [v80] }, "verify"],
    [
      "与 0079 一起升级仍需收敛 ACL",
      { migrations: [v78, v79, v80], pending: [v79, v80] },
      "bootstrap",
    ],
    ["保留任务目录升级不重绑既有 ACL", { migrations: [v80, v81], pending: [v81] }, "verify"],
    ["保留任务心跳升级不重绑既有 ACL", { migrations: [v80, v81, v82], pending: [v82] }, "verify"],
    ["删除孤表迁移应用时收敛 ACL", { migrations: [v82, v83], pending: [v83] }, "bootstrap"],
    ["删除孤表后重复部署只校验 ACL", { migrations: [v82, v83], pending: [] }, "verify"],
    ["多协议约束升级不重绑既有 ACL", { migrations: [v83, v84], pending: [v84] }, "verify"],
    ["多协议约束重复部署只校验 ACL", { migrations: [v83, v84], pending: [] }, "verify"],
    ["新增网页配置时只校验新配置与既有 ACL", { migrations: [v84, v85], pending: [v85] }, "verify"],
    ["浏览器沙箱探活列升级不重绑既有 ACL", { migrations: [v85, v86], pending: [v86] }, "verify"],
    ["浏览器沙箱探活列重复部署只校验 ACL", { migrations: [v85, v86], pending: [] }, "verify"],
    [
      "浏览器会话策略键约束升级不重绑既有 ACL",
      { migrations: [v86, v87], pending: [v87] },
      "verify",
    ],
    ["浏览器会话策略键约束重复部署只校验 ACL", { migrations: [v86, v87], pending: [] }, "verify"],
    [
      "200 槽并发上限约束升级不重绑既有 ACL",
      { migrations: [v87, v88, v89], pending: [v89] },
      "verify",
    ],
    [
      "200 槽并发上限约束重复部署只校验 ACL",
      { migrations: [v87, v88, v89], pending: [] },
      "verify",
    ],
    ["完整上下文迁移直接授予新对象权限", { migrations: [v93, v94], pending: [v94] }, "verify"],
    ["完整上下文重复部署只校验 ACL", { migrations: [v93, v94], pending: [] }, "verify"],
    ["完整上下文快照重复部署只校验 ACL", { migrations: [v94, v95], pending: [] }, "verify"],
    ["结算证据视图由迁移直接授权", { migrations: [v102, v103], pending: [v103] }, "verify"],
    ["结算证据视图重复部署只校验 ACL", { migrations: [v102, v103], pending: [] }, "verify"],
    ["CLI 续期视图由迁移直接授权", { migrations: [v105, v106], pending: [v106] }, "verify"],
    ["CLI 续期重复部署只校验 ACL", { migrations: [v105, v106], pending: [] }, "verify"],
    ["后台交付视图由迁移直接授权", { migrations: [v106, v107], pending: [v107] }, "verify"],
    ["后台交付视图重复部署只校验 ACL", { migrations: [v106, v107], pending: [] }, "verify"],
    ["取证判定视图沿用既有授权", { migrations: [v107, v108], pending: [v108] }, "verify"],
    ["取证缺口视图沿用既有授权", { migrations: [v108, v109], pending: [v109] }, "verify"],
    ["运行归属视图沿用既有授权", { migrations: [v109, v110], pending: [v110] }, "verify"],
    ["取证缺口视图重复部署只校验 ACL", { migrations: [v108, v109], pending: [] }, "verify"],
    ["干预发送者列沿用回执表授权", { migrations: [v111, v112], pending: [v112] }, "verify"],
    [
      "筛查设置与干预发送者同批升级只校验 ACL",
      { migrations: [v110, v111, v112], pending: [v111, v112] },
      "verify",
    ],
    ["干预发送者重复部署只校验 ACL", { migrations: [v111, v112], pending: [] }, "verify"],
    ["评测前文升级不重绑既有 ACL", { migrations: [v113, v115], pending: [v115] }, "verify"],
    ["评测前文重复部署只校验 ACL", { migrations: [v113, v115], pending: [] }, "verify"],
    ["失败原因表升级不重绑既有 ACL", { migrations: [v115, v116], pending: [v116] }, "verify"],
    ["失败原因表重复部署只校验 ACL", { migrations: [v115, v116], pending: [] }, "verify"],
    ["注册默认值视图由迁移直接授权", { migrations: [v116, v117], pending: [v117] }, "verify"],
    ["注册默认值重复部署只校验 ACL", { migrations: [v116, v117], pending: [] }, "verify"],
    ["轨迹正文升级直接授权", { migrations: [v117, v118], pending: [v118] }, "verify"],
    ["轨迹正文重复部署只校验 ACL", { migrations: [v117, v118], pending: [] }, "verify"],
    ["HTTP 工具注册升级直接授权", { migrations: [v118, v119], pending: [v119] }, "verify"],
    ["HTTP 工具注册重复部署只校验 ACL", { migrations: [v118, v119], pending: [] }, "verify"],
    [
      "阿里云沙箱供应商约束升级不重绑既有 ACL",
      { migrations: [v119, v120], pending: [v120] },
      "verify",
    ],
    ["阿里云沙箱供应商约束重复部署只校验 ACL", { migrations: [v119, v120], pending: [] }, "verify"],
    ["对话沙箱创建复查升级只校验 ACL", { migrations: [v120, v121], pending: [v121] }, "verify"],
    ["对话沙箱创建复查重复部署只校验 ACL", { migrations: [v120, v121], pending: [] }, "verify"],
    ["多轮评测迁移自行授权", { migrations: [v127, v128], pending: [v127, v128] }, "verify"],
    ["多轮评测重复部署只校验 ACL", { migrations: [v127, v128], pending: [] }, "verify"],
    ["Agent 历史查询升级只校验 ACL", { migrations: [v128, v129], pending: [v129] }, "verify"],
    ["Agent 历史查询重复部署只校验 ACL", { migrations: [v128, v129], pending: [] }, "verify"],
    [
      "与 0083 同批升级仍需收敛 ACL",
      { migrations: [v82, v83, v84], pending: [v83, v84] },
      "bootstrap",
    ],
    ["全新建库：43 与后续迁移同批", { migrations: all, pending: all }, "bootstrap"],
    [
      "待执行包含集合外的 43",
      { migrations: all, pending: [v43, v44, v45, v46, v47, v48] },
      "bootstrap",
    ],
    [
      "最新迁移为集合外的 55",
      { migrations: [...all, m(55, "future_change")], pending: [m(55, "future_change")] },
      "bootstrap",
    ],
    [
      "待执行 0044-0049 以外的新迁移",
      {
        migrations: [...all, m(55, "future_change")],
        pending: [v44, v45, v46, v47, v48, v49, m(55, "future_change")],
      },
      "bootstrap",
    ],
    [
      "最新为 0054 但版本名不符",
      { migrations: [v43, m(54, "renamed")], pending: [m(54, "renamed")] },
      "bootstrap",
    ],
    [
      "外部迁移目录，即使组合合法",
      { migrations: all, pending: [v44, v45], customDirectory: true },
      "bootstrap",
    ],
    ["展示偏好新表由迁移直接授权", { migrations: [v111, v113], pending: [v113] }, "verify"],
    ["展示偏好重复部署只校验 ACL", { migrations: [v111, v113], pending: [] }, "verify"],
    ["目录为空", { migrations: [], pending: [] }, "bootstrap"],
  ])("%s → 选择对应路径", (_name, input, expected) => {
    expect(runtimeAccessPath({ customDirectory: false, ...input })).toBe(expected);
  });
});
