import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import type { AdminAgentRevisionHistory } from "@hoox/protocol";
import { useQueries } from "@tanstack/react-query";
import { Tooltip } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EvaluationRedesignAgentApiContract } from "./evaluation-redesign-api.js";
import { evaluationRedesignKey } from "./evaluation-redesign-session.js";

export type AgentRevisionSummaryItem = AdminAgentRevisionHistory["items"][number];
export type RevisionStatus = AgentRevisionSummaryItem["status"];

export const DEFAULT_REVISION_NOTES_MAX_LENGTH = 20;

export const revisionStatusLabels: Readonly<Record<RevisionStatus, string>> = {
  draft: "草稿",
  published: "已发布",
  revoked: "已撤销",
};

export interface RevisionLabelEntry {
  readonly revisionId: string;
  readonly definitionId: string;
  /** 同一个 Agent 内按创建顺序从 1 开始的版本序号。 */
  readonly sequenceNumber: number;
  readonly status: RevisionStatus;
  readonly versionNotes?: string | undefined;
  readonly displayName?: string | undefined;
}

export function revisionMapKey(definitionId: string, revisionId: string): string {
  return `${definitionId}\u0000${revisionId}`;
}

export function normalizeVersionNotes(notes: string | undefined): string | undefined {
  if (notes === undefined) return undefined;
  const normalized = notes.trim().replace(/\s+/gu, " ");
  return normalized.length > 0 ? normalized : undefined;
}

export function truncateVersionNotes(
  notes: string | undefined,
  maxLength = DEFAULT_REVISION_NOTES_MAX_LENGTH,
): string | undefined {
  const normalized = normalizeVersionNotes(notes);
  if (normalized === undefined) return undefined;
  const chars = Array.from(normalized);
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join("")}…` : normalized;
}

/**
 * 将一个或多个 Agent 的版本历史映射为按 `(definitionId, revisionId)` 索引的可读标签元数据。
 * 版本序号在同一个 Agent 内按创建顺序独立编号；优先采用服务端持久化且唯一递增的 revision 序号，
 * 以便非管理员过滤掉草稿时仍保留真实版本序号，缺失或冲突时回退按 createdAt 升序编号。
 */
export function buildRevisionLabelMap(
  items: readonly AgentRevisionSummaryItem[],
): ReadonlyMap<string, RevisionLabelEntry> {
  const byDefinition = new Map<string, Map<string, AgentRevisionSummaryItem>>();
  for (const item of items) {
    let seen = byDefinition.get(item.definitionId);
    if (!seen) {
      seen = new Map();
      byDefinition.set(item.definitionId, seen);
    }
    seen.set(item.id, item);
  }

  const map = new Map<string, RevisionLabelEntry>();
  for (const [definitionId, seen] of byDefinition) {
    const defItems = [...seen.values()];
    const revisions = defItems.map((item) => item.revision);
    const hasUniquePositiveRevisions =
      revisions.every((value) => Number.isInteger(value) && value >= 1) &&
      new Set(revisions).size === revisions.length;

    const ordered = hasUniquePositiveRevisions
      ? defItems
      : [...defItems].sort((left, right) => {
          const leftTime = Date.parse(left.createdAt);
          const rightTime = Date.parse(right.createdAt);
          if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
            return leftTime - rightTime;
          }
          if (left.revision !== right.revision) return left.revision - right.revision;
          return left.id.localeCompare(right.id);
        });

    ordered.forEach((item, index) => {
      const sequenceNumber = hasUniquePositiveRevisions ? item.revision : index + 1;
      map.set(revisionMapKey(definitionId, item.id), {
        revisionId: item.id,
        definitionId,
        sequenceNumber,
        status: item.status,
        ...(item.versionNotes === undefined ? {} : { versionNotes: item.versionNotes }),
        displayName: item.displayName,
      });
    });
  }

  return map;
}

export function lookupRevisionLabel(
  map: ReadonlyMap<string, RevisionLabelEntry>,
  definitionId: string,
  revisionId: string,
): RevisionLabelEntry | undefined {
  return map.get(revisionMapKey(definitionId, revisionId));
}

export function formatRevisionLabel({
  info,
  fallbackStatus,
  maxNotesLength = DEFAULT_REVISION_NOTES_MAX_LENGTH,
}: {
  readonly info?: RevisionLabelEntry | undefined;
  readonly fallbackStatus?: RevisionStatus | undefined;
  readonly maxNotesLength?: number | undefined;
}): string {
  const parts: string[] = [];
  if (info !== undefined) {
    parts.push(`第 ${info.sequenceNumber} 版`);
    const notes = truncateVersionNotes(info.versionNotes, maxNotesLength);
    if (notes !== undefined) parts.push(notes);
    parts.push(revisionStatusLabels[info.status]);
    return parts.join(" · ");
  }
  parts.push("未知版本");
  if (fallbackStatus !== undefined) {
    parts.push(revisionStatusLabels[fallbackStatus]);
  }
  return parts.join(" · ");
}

export function formatRevisionTooltip({
  revisionId,
  info,
  batchId,
}: {
  readonly revisionId?: string | undefined;
  readonly info?: RevisionLabelEntry | undefined;
  readonly batchId?: string | undefined;
}): string {
  const lines: string[] = [];
  const fullNotes = normalizeVersionNotes(info?.versionNotes);
  if (fullNotes !== undefined) {
    lines.push(`版本说明：${fullNotes}`);
  }
  if (revisionId) {
    lines.push(`Revision ID：${revisionId}`);
  }
  if (batchId) {
    lines.push(`批次 ID：${batchId}`);
  }
  return lines.join("\n");
}

/**
 * 为评测页面中出现的 Agent 补查版本历史，用于把 Revision ID 映射为可读版本标签。
 * 单个 Agent 版本历史读取失败时静默回退，不阻断主页面渲染。
 */
export function useAgentRevisionLabelMap({
  agents,
  session,
  definitionIds,
  enabled = true,
}: {
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly session: string;
  readonly definitionIds: readonly (string | undefined)[];
  readonly enabled?: boolean;
}): ReadonlyMap<string, RevisionLabelEntry> {
  const idsKey = [...new Set(definitionIds.filter((id): id is string => Boolean(id)))]
    .sort()
    .join("\u0000");
  const uniqueIds = useMemo(() => (idsKey === "" ? [] : idsKey.split("\u0000")), [idsKey]);

  return useQueries({
    queries: uniqueIds.map((definitionId) => ({
      queryKey: evaluationRedesignKey(session, "agent-revisions", definitionId),
      queryFn: () => agents.listAgentRevisions(definitionId),
      enabled,
      staleTime: 30_000,
      gcTime: 0,
      retry: false,
    })),
    combine: (results) => {
      const items: AgentRevisionSummaryItem[] = [];
      for (const result of results) {
        if (result.data?.items) {
          items.push(...result.data.items);
        }
      }
      return buildRevisionLabelMap(items);
    },
  });
}

export function RevisionLabel({
  revisionId,
  info,
  fallbackStatus,
  batchId,
  copyValue,
  copyLabel = "复制 Revision ID",
  maxNotesLength,
  showCopy = true,
  className,
}: {
  readonly revisionId: string;
  readonly info?: RevisionLabelEntry | undefined;
  readonly fallbackStatus?: RevisionStatus | undefined;
  readonly batchId?: string | undefined;
  readonly copyValue?: string | undefined;
  readonly copyLabel?: string | undefined;
  readonly maxNotesLength?: number | undefined;
  readonly showCopy?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const label = formatRevisionLabel({ info, fallbackStatus, maxNotesLength });
  const tooltipText = formatRevisionTooltip({ revisionId, info, batchId });
  const copyTarget = copyValue ?? revisionId;

  return (
    <span className={className ? `eval-revision-label ${className}` : "eval-revision-label"}>
      <Tooltip title={<span style={{ whiteSpace: "pre-line" }}>{tooltipText}</span>}>
        <span className="eval-revision-label-text" title={tooltipText}>
          {label}
        </span>
      </Tooltip>
      {showCopy && copyTarget && (
        <Tooltip title={copied ? "已复制" : `${copyLabel}（${copyTarget}）`}>
          <button
            type="button"
            className="eval-revision-copy-btn"
            aria-label={copyLabel}
            title={`${copyLabel}（${copyTarget}）`}
            onClick={(event) => {
              event.stopPropagation();
              if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
              void navigator.clipboard
                .writeText(copyTarget)
                .then(() => {
                  setCopied(true);
                  window.clearTimeout(timerRef.current);
                  timerRef.current = window.setTimeout(() => setCopied(false), 1500);
                })
                .catch(() => {});
            }}
          >
            {copied ? <CheckOutlined /> : <CopyOutlined />}
          </button>
        </Tooltip>
      )}
    </span>
  );
}
