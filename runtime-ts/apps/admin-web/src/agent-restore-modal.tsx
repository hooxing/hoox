import { adminErrorMessage, displayError } from "./admin-error-message.js";
import { localeOf, type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import type { AdminAgentRevisionHistory } from "@hoox/protocol";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Modal, Space, Tag } from "antd";
import { useEffect, useMemo, useState } from "react";
import { agentSessionKey } from "./agent-harness.js";
import { AdminApiError } from "./api.js";
import { isAuthDenied } from "./evaluation-redesign-session.js";
import { formatTimestamp } from "./format-time.js";
import { formatAgentCreator } from "./skill-version-format.js";

export type RestoreRevisionCandidate = AdminAgentRevisionHistory["items"][number];

export interface RestoreErrorDisplay {
  readonly title: string;
  readonly description?: string | undefined;
  readonly canRefresh: boolean;
}

/**
 * 计算恢复弹窗的默认选中版本：
 * 1. 若撤销前的 currentRevisionId 本身未撤销（防御兼容），优先选中它；
 * 2. 正常情况下撤销当前版本才会使 Agent 进入 revoked，因此默认选中撤销前版本号最高的未撤销已发布版本；
 * 3. 若无未撤销已发布版本，则回退至版本号最高的未撤销草稿；全部已撤销时返回 undefined。
 */
export function selectDefaultRestoreRevision(
  currentRevisionId: string | undefined,
  revisions: readonly Pick<RestoreRevisionCandidate, "id" | "revision" | "status">[],
): string | undefined {
  const eligible = revisions.filter((item) => item.status !== "revoked");
  if (eligible.length === 0) return undefined;
  if (currentRevisionId !== undefined) {
    const currentEligible = eligible.find((item) => item.id === currentRevisionId);
    if (currentEligible) return currentEligible.id;
  }
  const byRevisionDesc = [...eligible].sort((left, right) => right.revision - left.revision);
  const latestPublished = byRevisionDesc.find((item) => item.status === "published");
  return latestPublished?.id ?? byRevisionDesc[0]?.id;
}

/**
 * 按后端 POST /agent-definitions/:id/restore 的错误码映射界面文案。
 */
export function formatRestoreError(error: unknown, t: AdminTranslate = zh): RestoreErrorDisplay {
  if (error instanceof AdminApiError) {
    if (error.code === "AGENT_NOT_REVOKED") {
      return {
        title: t("theAgentIsNotCurrently"),
        description: t("pleaseRefreshTheVersionList"),
        canRefresh: true,
      };
    }
    if (error.status === 409) {
      return {
        title: t("agentStatusChangedRecoveryNot"),
        description: t("thisAgentMayHaveBeen"),
        canRefresh: true,
      };
    }
    if (error.status === 400) {
      return {
        title: t("unableToRestoreSelectedVersion"),
        description: adminErrorMessage(error, t).trim() || t("somethingWentWrongPleaseTry5"),
        canRefresh: false,
      };
    }
    if (error.status === 403) {
      return {
        title: t("theCurrentAccountDoesNot3"),
        canRefresh: false,
      };
    }
    const detail = adminErrorMessage(error, t).trim();
    return {
      title: t("ifRecoveryFailsPleaseTry"),
      ...(detail && detail !== t("ifRecoveryFailsPleaseTry") ? { description: detail } : {}),
      canRefresh: false,
    };
  }
  if (error instanceof Error) {
    const detail = displayError(error, t).trim();
    return {
      title: t("ifRecoveryFailsPleaseTry"),
      ...(detail && detail !== t("ifRecoveryFailsPleaseTry") ? { description: detail } : {}),
      canRefresh: false,
    };
  }
  return {
    title: t("ifRecoveryFailsPleaseTry"),
    canRefresh: false,
  };
}

function formatRevisionNotes(value: string | undefined, t: AdminTranslate = zh): string {
  const notes = value?.trim().replace(/\s+/gu, " ") || t("noVersionOfTheNote");
  const characters = Array.from(notes);
  return characters.length > 100 ? `${characters.slice(0, 100).join("")}…` : notes;
}

export function AgentRestoreModal({
  open,
  session,
  definitionId,
  agentName,
  currentRevisionId,
  expectedGeneration,
  revisions,
  writeLocked,
  writeLockReason,
  canStartWrite,
  onRestore,
  onRefresh,
  onClose,
  onRestored,
}: {
  readonly open: boolean;
  readonly session: string;
  readonly definitionId: string;
  readonly agentName: string;
  readonly currentRevisionId?: string | undefined;
  readonly expectedGeneration: number;
  readonly revisions: readonly RestoreRevisionCandidate[];
  readonly writeLocked: boolean;
  readonly writeLockReason?: string | undefined;
  readonly canStartWrite: () => boolean;
  readonly onRestore: (revisionId: string, expectedGeneration: number) => Promise<unknown>;
  readonly onRefresh: () => Promise<unknown>;
  readonly onClose: () => void;
  readonly onRestored: (revision: RestoreRevisionCandidate) => void;
}) {
  const { t } = useAdminCopy();
  const sortedRevisions = useMemo(
    () => [...revisions].sort((left, right) => right.revision - left.revision),
    [revisions],
  );
  const defaultRevisionId = useMemo(
    () => selectDefaultRestoreRevision(currentRevisionId, sortedRevisions),
    [currentRevisionId, sortedRevisions],
  );
  const eligibleCount = useMemo(
    () => sortedRevisions.filter((item) => item.status !== "revoked").length,
    [sortedRevisions],
  );
  const recommendedPublishedId = useMemo(() => {
    const currentItem = sortedRevisions.find((item) => item.id === currentRevisionId);
    if (currentItem && currentItem.status !== "revoked") return undefined;
    return sortedRevisions.find((item) => item.status === "published")?.id;
  }, [currentRevisionId, sortedRevisions]);

  const [selectedRevisionId, setSelectedRevisionId] = useState<string | undefined>(
    defaultRevisionId,
  );
  const [submitError, setSubmitError] = useState<RestoreErrorDisplay>();
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (
      selectedRevisionId !== undefined &&
      sortedRevisions.some((item) => item.id === selectedRevisionId && item.status !== "revoked")
    ) {
      return;
    }
    setSelectedRevisionId(defaultRevisionId);
  }, [open, selectedRevisionId, sortedRevisions, defaultRevisionId]);

  const selectedRevision = sortedRevisions.find(
    (item) => item.id === selectedRevisionId && item.status !== "revoked",
  );

  const restoreMutation = useMutation({
    mutationKey: agentSessionKey(session, "restore-definition", definitionId),
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (target: RestoreRevisionCandidate) => {
      await onRestore(target.id, expectedGeneration);
      return target;
    },
    onSuccess: (target) => {
      setSubmitError(undefined);
      onRestored(target);
    },
    onError: (caught) => {
      if (isAuthDenied(caught)) return;
      setSubmitError(formatRestoreError(caught, t));
    },
  });

  const busy = restoreMutation.isPending || refreshing;

  async function handleRefresh() {
    setRefreshing(true);
    setSubmitError(undefined);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Modal
      open={open}
      title={t("confirmRestored", agentName)}
      width={600}
      okText={t("confirmRecoveryAndOnline")}
      cancelText={t("cancel")}
      confirmLoading={restoreMutation.isPending}
      okButtonProps={{
        disabled: writeLocked || refreshing || !selectedRevision,
        title: writeLocked ? writeLockReason : undefined,
      }}
      onCancel={() => {
        if (!busy) onClose();
      }}
      onOk={() => {
        if (!selectedRevision || busy || !canStartWrite()) return;
        setSubmitError(undefined);
        restoreMutation.mutate(selectedRevision);
      }}
    >
      <div className="user-app-modal-body">
        <Alert
          type="warning"
          showIcon
          title={t("onceRestoredTheSelectedVersion")}
          description={t("allValidApiKeysWill")}
        />

        {eligibleCount === 0 ? (
          <div className="agent-restore-empty-box" role="status">
            <strong>{t("noUncancellableVersionRecoverable")}</strong>
            <div className="agent-muted-text">{t("theEntireHistoricalVersionOf")}</div>
          </div>
        ) : (
          <div>
            <div className="agent-restore-picker-label">
              <span>{t("chooseAVersionToRestore")}</span>
              <span className="agent-muted-text agent-sub-meta">{t("unoptionalVersion")}</span>
            </div>
            <div
              className="agent-restore-rev-list"
              role="radiogroup"
              aria-label={t("chooseAVersionToRestore2")}
            >
              {sortedRevisions.map((item) => {
                const isItemRevoked = item.status === "revoked";
                const isChecked = !isItemRevoked && selectedRevision?.id === item.id;
                const isPrevCurrent = item.id === currentRevisionId;
                const isRecommended = !isItemRevoked && item.id === recommendedPublishedId;
                return (
                  <label
                    key={item.id}
                    className={`agent-restore-rev-option${isChecked ? " is-checked" : ""}${isItemRevoked ? " is-disabled" : ""}`}
                    aria-disabled={isItemRevoked || undefined}
                  >
                    <input
                      type="radio"
                      name={`restore-revision-${definitionId}`}
                      value={item.id}
                      checked={isChecked}
                      disabled={isItemRevoked || busy}
                      onChange={() => {
                        setSelectedRevisionId(item.id);
                        setSubmitError(undefined);
                      }}
                    />
                    <div className="agent-restore-rev-body">
                      <div className="agent-restore-rev-head">
                        <span className="agent-restore-rev-title">
                          {t("agentDefinitionsLabel2", item.revision)}
                        </span>
                        <Space size={4} wrap>
                          {isPrevCurrent && <Tag>{t("currentVersionBeforeUndoing")}</Tag>}
                          {isRecommended && (
                            <Tag color="blue">{t("recentlyAvailablePublishedVersion")}</Tag>
                          )}
                          {isItemRevoked ? (
                            <Tag color="error">{t("undoedNotOptional")}</Tag>
                          ) : item.status === "published" ? (
                            <Tag color="success">{t("published")}</Tag>
                          ) : (
                            <Tag color="warning">{t("draft")}</Tag>
                          )}
                        </Space>
                      </div>
                      <div className="agent-restore-rev-note">
                        {isItemRevoked
                          ? t(
                              "repeatedPermanentlyCouldNotRestore",
                              formatRevisionNotes(item.versionNotes, t),
                            )
                          : formatRevisionNotes(item.versionNotes, t)}
                      </div>
                      <div className="agent-restore-rev-meta">
                        {formatTimestamp(item.createdAt, localeOf(t))} ·{" "}
                        {formatAgentCreator(item, t)}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <p className="agent-restore-footnote">
          {selectedRevision
            ? t("whenConfirmedTheVersionWill", selectedRevision.revision)
            : t("theAgentDoesNotCurrently")}
        </p>

        {submitError && (
          <Alert
            type="error"
            showIcon
            title={submitError.title}
            description={submitError.description}
            action={
              submitError.canRefresh ? (
                <Button size="small" loading={refreshing} onClick={() => void handleRefresh()}>
                  {t("refreshVersion")}
                </Button>
              ) : undefined
            }
          />
        )}
      </div>
    </Modal>
  );
}
