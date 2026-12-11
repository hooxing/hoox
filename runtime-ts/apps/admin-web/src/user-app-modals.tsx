import { useAdminCopy } from "./i18n/copy.js";
import { Alert, Modal } from "antd";

export function RebindUserAppModal({
  open,
  currentAgentName,
  currentAgentRevision,
  targetAgentName,
  targetAgentRevision,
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
      title={t("confirmingReplacementUserSpecificBindings")}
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
          title={t("theOnlyBindingThatS")}
          description={
            <span>
              <strong>{currentAgentName}</strong>
              {currentAgentRevision !== undefined
                ? t("agentDefinitionsLabel", currentAgentRevision)
                : ""}
              {" → "}
              <strong>{targetAgentName}</strong>
              {targetAgentRevision !== undefined
                ? t("agentDefinitionsLabel", targetAgentRevision)
                : ""}
            </span>
          }
        />
        <ul className="user-app-impact-list">
          <li>
            <strong>{t("allConversationsIncludingOldOnes")}</strong>
            {t("whenTheUserCreatesA", targetAgentName)}
          </li>
          <li>
            <strong>{t("theChatRecordIsKept")}</strong>
            {t("historicalMessagesAreKeptAnd")}
          </li>
          <li>
            <strong>{t("oldActiveStatusIsDisabled")}</strong>
            {t("theOldAgentToolCall")}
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
      title={t("areYouSureYouWant2")}
      okText={t("confirmCloseUser")}
      cancelText={t("keepItOpen")}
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
          title={t("whenClosedTheUserEnd")}
          description={t("itAppliesToTheSetting")}
        />
        <ul className="user-app-impact-list">
          <li>
            <strong>{t("userAndFrontPageAre")}</strong>
            <code>/app</code>
            {t("withRootPath")}
            <code>/</code>
            {t("andAllUserPublicPages")}
          </li>
          <li>
            <strong>{t("backstageAndApiAreCompletely")}</strong>
            {t("manageBackstage")}
            <code>/admin</code>
            {t("canContinueIndependentlyAllApi")}
            <code>/v1/threads</code>
            {t("continueToBeCarriedOut")}
          </li>
          <li>
            <strong>{t("configureWithHistoricalDataRetention")}</strong>
            {t("theCurrentBindingRelationshipHistorical", currentAgentName)}
          </li>
        </ul>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}
