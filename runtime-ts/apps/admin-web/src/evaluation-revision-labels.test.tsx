// @vitest-environment jsdom

import { message } from "antd";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  type AgentRevisionSummaryItem,
  RevisionLabel,
  buildRevisionLabelMap,
  formatRevisionLabel,
  formatRevisionTooltip,
  lookupRevisionLabel,
  truncateVersionNotes,
} from "./evaluation-revision-labels.js";
import { render, settle } from "./testing/admin-component.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

function makeRevision(
  overrides: Partial<AgentRevisionSummaryItem> &
    Pick<AgentRevisionSummaryItem, "id" | "definitionId" | "revision" | "status" | "createdAt">,
): AgentRevisionSummaryItem {
  return {
    digest: "a".repeat(64),
    createdBy: "admin_fixture",
    displayName: "退款助手",
    hasEvaluations: false,
    ...overrides,
  };
}

describe("评测页面 Agent Revision 可读标签", () => {
  it("按「第 N 版 · 版本说明 · 状态」格式化标签，超长说明自动截断", () => {
    const map = buildRevisionLabelMap([
      makeRevision({
        id: "agent_revision_import_dad00a751a9f",
        definitionId: "agent_refund",
        revision: 3,
        status: "published",
        versionNotes: "换了退款话术",
        createdAt: "2026-11-29T12:00:00.000Z",
      }),
      makeRevision({
        id: "agent_revision_long_notes",
        definitionId: "agent_refund",
        revision: 4,
        status: "draft",
        versionNotes: "优化售后退款话术并补充异常订单人工兜底与工单转接说明",
        createdAt: "2026-11-29T13:00:00.000Z",
      }),
    ]);

    const published = lookupRevisionLabel(
      map,
      "agent_refund",
      "agent_revision_import_dad00a751a9f",
    );
    expect(formatRevisionLabel({ info: published })).toBe("第 3 版 · 换了退款话术 · 已发布");

    const longNotes = lookupRevisionLabel(map, "agent_refund", "agent_revision_long_notes");
    expect(formatRevisionLabel({ info: longNotes })).toBe(
      "第 4 版 · 优化售后退款话术并补充异常订单人工兜底与… · 草稿",
    );
    expect(truncateVersionNotes("  多行\n说明   带空格  ")).toBe("多行 说明 带空格");
  });

  it("没有版本说明或说明为空白时省略说明段，未知版本回退不暴露原始 ID", () => {
    const map = buildRevisionLabelMap([
      makeRevision({
        id: "rev_no_notes",
        definitionId: "agent_refund",
        revision: 1,
        status: "published",
        createdAt: "2026-11-29T10:00:00.000Z",
      }),
      makeRevision({
        id: "rev_blank_notes",
        definitionId: "agent_refund",
        revision: 2,
        status: "draft",
        versionNotes: "   \n\t  ",
        createdAt: "2026-11-29T11:00:00.000Z",
      }),
      makeRevision({
        id: "rev_revoked",
        definitionId: "agent_refund",
        revision: 3,
        status: "revoked",
        createdAt: "2026-11-29T12:00:00.000Z",
      }),
    ]);

    expect(
      formatRevisionLabel({ info: lookupRevisionLabel(map, "agent_refund", "rev_no_notes") }),
    ).toBe("第 1 版 · 已发布");
    expect(
      formatRevisionLabel({ info: lookupRevisionLabel(map, "agent_refund", "rev_blank_notes") }),
    ).toBe("第 2 版 · 草稿");
    expect(
      formatRevisionLabel({ info: lookupRevisionLabel(map, "agent_refund", "rev_revoked") }),
    ).toBe("第 3 版 · 已撤销");
    expect(formatRevisionLabel({ info: undefined, fallbackStatus: "draft" })).toBe(
      "未知版本 · 草稿",
    );
  });

  it("同一个 Agent 多个版本按创建顺序编号，不同 Agent 相互独立", () => {
    // 后端 listRevisions 按 revision DESC 返回，且多个 Agent 混合时各自独立编号。
    const map = buildRevisionLabelMap([
      makeRevision({
        id: "rev_refund_3",
        definitionId: "agent_refund",
        revision: 3,
        status: "draft",
        versionNotes: "第三次迭代",
        createdAt: "2026-11-29T12:00:00.000Z",
      }),
      makeRevision({
        id: "rev_refund_1",
        definitionId: "agent_refund",
        revision: 1,
        status: "published",
        versionNotes: "首版上线",
        createdAt: "2026-11-29T10:00:00.000Z",
      }),
      makeRevision({
        id: "rev_refund_2",
        definitionId: "agent_refund",
        revision: 2,
        status: "published",
        versionNotes: "补充风控",
        createdAt: "2026-11-29T11:00:00.000Z",
      }),
      makeRevision({
        id: "rev_billing_2",
        definitionId: "agent_billing",
        revision: 2,
        status: "published",
        versionNotes: "账单口径调整",
        createdAt: "2026-11-29T11:30:00.000Z",
      }),
      makeRevision({
        id: "rev_billing_1",
        definitionId: "agent_billing",
        revision: 1,
        status: "published",
        createdAt: "2026-11-29T09:00:00.000Z",
      }),
    ]);

    expect(lookupRevisionLabel(map, "agent_refund", "rev_refund_1")?.sequenceNumber).toBe(1);
    expect(lookupRevisionLabel(map, "agent_refund", "rev_refund_2")?.sequenceNumber).toBe(2);
    expect(lookupRevisionLabel(map, "agent_refund", "rev_refund_3")?.sequenceNumber).toBe(3);
    expect(lookupRevisionLabel(map, "agent_billing", "rev_billing_1")?.sequenceNumber).toBe(1);
    expect(lookupRevisionLabel(map, "agent_billing", "rev_billing_2")?.sequenceNumber).toBe(2);

    // 即使 revision 序号冲突（例如测试夹具未区分 revision），也按 createdAt 创建顺序编号。
    const fallbackOrdered = buildRevisionLabelMap([
      makeRevision({
        id: "rev_late",
        definitionId: "agent_dup",
        revision: 1,
        status: "draft",
        createdAt: "2026-11-29T14:00:00.000Z",
      }),
      makeRevision({
        id: "rev_early",
        definitionId: "agent_dup",
        revision: 1,
        status: "published",
        createdAt: "2026-11-29T08:00:00.000Z",
      }),
    ]);
    expect(lookupRevisionLabel(fallbackOrdered, "agent_dup", "rev_early")?.sequenceNumber).toBe(1);
    expect(lookupRevisionLabel(fallbackOrdered, "agent_dup", "rev_late")?.sequenceNumber).toBe(2);
  });

  it("RevisionLabel 主文本不显示原始 ID，悬浮提示保留完整说明 并支持一键复制", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    const info = {
      revisionId: "agent_revision_import_dad00a751a9f",
      definitionId: "agent_refund",
      sequenceNumber: 3,
      status: "published" as const,
      versionNotes: "优化售后退款话术并补充异常订单人工兜底与工单转接说明",
    };

    const view = render(<RevisionLabel revisionId={info.revisionId} info={info} />);
    await settle();

    expect(view.textContent).toBe("第 3 版 · 优化售后退款话术并补充异常订单人工兜底与… · 已发布");
    expect(view.textContent).not.toContain("agent_revision_import_dad00a751a9f");
    expect(view.textContent).not.toContain("batch_evidence_01");

    const textEl = view.querySelector<HTMLElement>(".eval-revision-label-text");
    expect(textEl?.hasAttribute("title")).toBe(false);
    expect(formatRevisionTooltip(info)).toBe(`版本说明：${info.versionNotes}`);
    const copyBtn = view.querySelector<HTMLButtonElement>('button[aria-label="复制标识"]');
    if (!copyBtn) throw new Error("未找到复制 Revision ID 按钮");
    act(() => copyBtn.click());
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "复制版本 ID",
    );
    expect(option).toBeDefined();
    try {
      await act(async () => option?.click());
      await waitForAssertion(() => {
        expect(document.querySelector(".ant-message")?.textContent).toContain("已复制");
      });
      expect(writeText).toHaveBeenCalledExactlyOnceWith("agent_revision_import_dad00a751a9f");
    } finally {
      await act(async () => message.destroy());
      await waitForAssertion(() => expect(document.querySelector(".ant-message")).toBeNull());
    }
  });
});
