import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { EllipsisOutlined } from "@ant-design/icons";
import type { AdminAgentRevisionHistory } from "@hoox/protocol";
import { useQueries } from "@tanstack/react-query";
import { Dropdown, Tooltip, message } from "antd";
import { useMemo } from "react";
import type { EvaluationRedesignAgentApiContract } from "./evaluation-redesign-api.js";
import { evaluationRedesignKey } from "./evaluation-redesign-session.js";

export type AgentRevisionSummaryItem = AdminAgentRevisionHistory["items"][number];
export type RevisionStatus = AgentRevisionSummaryItem["status"];

export const DEFAULT_REVISION_NOTES_MAX_LENGTH = 20;

export const revisionStatusLabels = (
  t: AdminTranslate = zh,
): Readonly<Record<RevisionStatus, string>> => ({
  draft: t("draft"),
  published: t("published"),
  revoked: t("revoked"),
});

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

export function formatRevisionLabel(
  {
    info,
    fallbackStatus,
    maxNotesLength = DEFAULT_REVISION_NOTES_MAX_LENGTH,
  }: {
    readonly info?: RevisionLabelEntry | undefined;
    readonly fallbackStatus?: RevisionStatus | undefined;
    readonly maxNotesLength?: number | undefined;
  },
  t: AdminTranslate = zh,
): string {
  const parts: string[] = [];
  if (info !== undefined) {
    parts.push(t("agentDefinitionsLabel2", info.sequenceNumber));
    const notes = truncateVersionNotes(info.versionNotes, maxNotesLength);
    if (notes !== undefined) parts.push(notes);
    parts.push(revisionStatusLabels(t)[info.status]);
    return parts.join(" · ");
  }
  parts.push(t("unknownVersion"));
  if (fallbackStatus !== undefined) {
    parts.push(revisionStatusLabels(t)[fallbackStatus]);
  }
  return parts.join(" · ");
}

export function formatRevisionTooltip(info?: RevisionLabelEntry, t: AdminTranslate = zh): string {
  const notes = normalizeVersionNotes(info?.versionNotes);
  return notes ? t("versionCaption", notes) : "";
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
  copyLabel,
  maxNotesLength,
  showCopy = true,
  className,
}: {
  readonly revisionId: string;
  readonly info?: RevisionLabelEntry | undefined;
  readonly fallbackStatus?: RevisionStatus | undefined;

  readonly batchId?: string;
  readonly copyValue?: string | undefined;
  readonly copyLabel?: string | undefined;
  readonly maxNotesLength?: number | undefined;
  readonly showCopy?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const { t } = useAdminCopy();
  const label = formatRevisionLabel({ info, fallbackStatus, maxNotesLength }, t);
  const tooltipText = formatRevisionTooltip(info, t);
  const copyTarget = copyValue ?? revisionId;

  return (
    <span className={className ? `eval-revision-label ${className}` : "eval-revision-label"}>
      <Tooltip title={tooltipText}>
        <span className="eval-revision-label-text">{label}</span>
      </Tooltip>
      {showCopy && copyTarget && (
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              { key: "revision", label: copyLabel ?? t("copyRevisionId") },
              ...(batchId ? [{ key: "batch", label: t("copyBatchId") }] : []),
            ],
            onClick: ({ key, domEvent }) => {
              domEvent.stopPropagation();
              const id = key === "batch" ? batchId : copyTarget;
              if (!id) return;
              void (async () => {
                try {
                  await navigator.clipboard.writeText(id);
                  void message.success(t("copied2"));
                } catch {
                  void message.error(t("copyFailedPleaseTryAgain"));
                }
              })();
            },
          }}
        >
          <button
            type="button"
            className="eval-revision-copy-btn"
            aria-label={t("copyIdentification")}
            onClick={(event) => event.stopPropagation()}
          >
            <EllipsisOutlined />
          </button>
        </Dropdown>
      )}
    </span>
  );
}
