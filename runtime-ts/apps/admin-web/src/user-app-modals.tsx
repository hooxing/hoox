import { useAdminCopy } from "./i18n/copy.js";
import { Alert, Modal } from "antd";

export function RebindUserAppModal({
  open,
  currentAgentName,
  currentAgentRevision,
  targetAgentName,
  targetAgentRevision,
  enabling = false,
  confirmLoading,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentName: string;
  readonly currentAgentRevision?: number | undefined;
  readonly targetAgentName: string;
  readonly targetAgentRevision?: number | undefined;
  readonly enabling?: boolean;
  readonly confirmLoading: boolean;
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useAdminCopy();
  return (
    <Modal
      open={open}
      destroyOnHidden
      title={t("confirmSwitchAgentTitle")}
      okText={t("confirmSwitchTo", targetAgentName)}
      cancelText={t("cancel")}
      confirmLoading={confirmLoading}
      onOk={onConfirm}
      onCancel={() => {
        if (!confirmLoading) onCancel();
      }}
    >
      <div className="user-app-modal-body">
        <Alert
          type="info"
          showIcon
          title={t(enabling ? "cliUserAppEnableAndBind" : "aboutToSwitchAgent")}
          description={
            <span>
              <strong>{currentAgentName}</strong>
              {currentAgentRevision !== undefined ? t("versionParen", currentAgentRevision) : ""}
              {" → "}
              <strong>{targetAgentName}</strong>
              {targetAgentRevision !== undefined ? t("versionParen", targetAgentRevision) : ""}
            </span>
          }
        />
        <ul className="user-app-impact-list">
          <li>
            <strong>{t("allConversationsFollowNew")}</strong>
            {t("switchRepliesNote", targetAgentName)}
          </li>
          <li>
            <strong>{t("chatHistoryKept")}</strong>
            {t("historyHandedOver")}
          </li>
          <li>
            <strong>{t("oldRunStateDiscardedLabel")}</strong>
            {t("oldRunStateDiscarded")}
          </li>
        </ul>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}

export function DisableUserAppModal({
  open,
  currentAgentName,
  confirmLoading,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentName: string;
  readonly confirmLoading: boolean;
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useAdminCopy();
  return (
    <Modal
      open={open}
      destroyOnHidden
      title={t("confirmCloseUserAppTitle")}
      okText={t("confirmCloseUserApp")}
      cancelText={t("keepOn")}
      okButtonProps={{ danger: true }}
      confirmLoading={confirmLoading}
      onOk={onConfirm}
      onCancel={() => {
        if (!confirmLoading) onCancel();
      }}
    >
      <div className="user-app-modal-body">
        <Alert
          type="warning"
          showIcon
          title={t("closeUserAppConsequence")}
          description={t("closeUserAppUseCase")}
        />
        <ul className="user-app-impact-list">
          <li>
            <strong>{t("userAppAndHomeUnreachable")}</strong>
            <code>/app</code>
            {t("closeAndRootPathMid")}
            <code>/</code>
            {t("closeAndRootPathEnd")}
          </li>
          <li>
            <strong>{t("adminAndApiUnaffected")}</strong>
            {t("adminConsolePathPrefix")}
            <code>/admin</code>
            {t("adminConsolePathMid")}
            <code>/v1/threads</code>
            {t("adminConsolePathEnd")}
          </li>
          <li>
            <strong>{t("configAndHistoryKept")}</strong>
            {t("configPreserved", currentAgentName)}
          </li>
        </ul>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}
