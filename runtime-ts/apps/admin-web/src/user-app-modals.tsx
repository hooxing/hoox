import { Alert, Modal } from "antd";
import { useAdminCopy } from "./i18n/copy.js";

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
        <p>{t("switchRepliesNote", targetAgentName)}</p>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}

export function DisableUserAppModal({
  open,
  confirmLoading,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentName?: string;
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
        <Alert type="warning" showIcon title={t("closeUserAppConsequence")} />
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}
