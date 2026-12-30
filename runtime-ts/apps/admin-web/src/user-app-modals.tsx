import { SearchOutlined } from "@ant-design/icons";
import type { AdminAgentDefinitionList } from "@hoox/protocol";
import { Alert, Button, Input, Modal, Spin } from "antd";
import { useEffect, useId, useMemo, useState } from "react";
import { AgentCard, AgentStatusTag } from "./agent-ui.js";
import { useAdminCopy } from "./i18n/copy.js";
import { USER_APP_FALLBACK_AGENT_ID } from "./user-app-api.js";

export function SelectBoundAgentModal({
  open,
  currentAgentId,
  currentAgentName,
  agents,
  loading = false,
  loadError,
  onRetryLoad,
  confirmLoading,
  error,
  onClearError,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentId: string;
  readonly currentAgentName: string;
  readonly agents: readonly AdminAgentDefinitionList["items"][number][];
  readonly loading?: boolean | undefined;
  readonly loadError?: string | undefined;
  readonly onRetryLoad?: (() => void) | undefined;
  readonly confirmLoading: boolean;
  readonly error?: string | undefined;
  readonly onClearError?: (() => void) | undefined;
  readonly onConfirm: (targetAgentId: string) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useAdminCopy();
  const radioName = useId();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string>();

  useEffect(() => {
    if (!open) {
      setSearch("");
      setSelectedId(undefined);
    }
  }, [open]);

  const keyword = search.trim().toLocaleLowerCase();
  const otherCandidatesCount = useMemo(
    () => agents.filter((item) => item.definition.id !== currentAgentId).length,
    [agents, currentAgentId],
  );
  const filtered = useMemo(() => {
    return agents
      .filter((item) => {
        if (!keyword) return true;
        const name = item.revision?.displayName ?? item.definition.id;
        const desc = item.description?.trim() ?? "";
        return `${name} ${desc}`.toLocaleLowerCase().includes(keyword);
      })
      .sort((left, right) => {
        const leftCurrent = left.definition.id === currentAgentId;
        const rightCurrent = right.definition.id === currentAgentId;
        if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1;
        return 0;
      });
  }, [agents, currentAgentId, keyword]);

  const selectedItem = agents.find((item) => item.definition.id === selectedId);
  const selectedName =
    selectedItem?.revision?.displayName ?? selectedItem?.definition.id ?? selectedId;
  const canConfirm =
    !loading && !loadError && selectedId !== undefined && selectedId !== currentAgentId;

  const diffContent =
    canConfirm && selectedName ? (
      <>
        <strong>{currentAgentName}</strong>
        {" → "}
        <strong>{selectedName}</strong>
      </>
    ) : !loading && !loadError && agents.length > 0 && otherCandidatesCount === 0 ? (
      t("noOtherPublishedAgents")
    ) : (
      t("selectTargetAgentPrompt")
    );

  return (
    <Modal
      open={open}
      destroyOnHidden
      width={660}
      className="user-app-rebind-modal"
      title={t("rebindAgentModalTitle")}
      okText={t("confirmChangeAgent")}
      cancelText={t("cancel")}
      confirmLoading={confirmLoading}
      okButtonProps={{ disabled: !canConfirm }}
      cancelButtonProps={{ disabled: confirmLoading }}
      onOk={() => {
        if (canConfirm && selectedId) onConfirm(selectedId);
      }}
      onCancel={() => {
        if (!confirmLoading) onCancel();
      }}
      footer={(_, { CancelBtn, OkBtn }) => (
        <div className="user-app-rebind-foot">
          <div className="user-app-rebind-diff">{diffContent}</div>
          <div className="user-app-btn-row">
            <CancelBtn />
            <OkBtn />
          </div>
        </div>
      )}
    >
      <div className="user-app-rebind-subbar">
        <div className="user-app-rebind-hint">{t("rebindAgentModalHint")}</div>
        <Input
          type="search"
          allowClear
          disabled={loading || Boolean(loadError) || confirmLoading}
          prefix={<SearchOutlined aria-hidden="true" />}
          className="user-app-rebind-search"
          aria-label={t("searchPublishedAgentsPlaceholder")}
          placeholder={t("searchPublishedAgentsPlaceholder")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      {loading ? (
        <div className="user-app-rebind-empty">
          <Spin aria-label={t("loadingAgents")} />
        </div>
      ) : loadError ? (
        <div className="user-app-rebind-error">
          <Alert
            type="error"
            showIcon
            title={loadError}
            action={
              onRetryLoad && (
                <Button size="small" onClick={onRetryLoad}>
                  {t("retry")}
                </Button>
              )
            }
          />
        </div>
      ) : (
        <fieldset className="user-app-rebind-list" aria-label={t("rebindAgentModalTitle")}>
          {filtered.length === 0 ? (
            <div className="user-app-rebind-empty">
              {agents.length === 0
                ? t("noPublishedAgentToConnect")
                : t("noMatchingPublishedAgents")}
            </div>
          ) : (
            <>
              {filtered.map((item) => {
                const isCurrent = item.definition.id === currentAgentId;
                const isBuiltin = item.definition.id === USER_APP_FALLBACK_AGENT_ID;
                const name = item.revision?.displayName ?? t("agentNameUnavailable");
                const desc = item.description?.trim() ?? "";
                return (
                  <AgentCard
                    key={item.definition.id}
                    variant="picker"
                    name={name}
                    description={desc}
                    isCurrent={isCurrent}
                    selected={item.definition.id === selectedId}
                    disabled={confirmLoading}
                    radioName={radioName}
                    onSelect={() => {
                      if (confirmLoading) return;
                      if (item.definition.id !== selectedId) {
                        setSelectedId(item.definition.id);
                        onClearError?.();
                      }
                    }}
                    badges={
                      <>
                        {isCurrent && (
                          <AgentStatusTag tone="green" dot>
                            {t("currentlyInUse")}
                          </AgentStatusTag>
                        )}
                        {isBuiltin && <AgentStatusTag>{t("builtinDefault")}</AgentStatusTag>}
                      </>
                    }
                  />
                );
              })}
              {!keyword && otherCandidatesCount === 0 && (
                <div className="user-app-rebind-note">{t("noOtherPublishedAgents")}</div>
              )}
            </>
          )}
        </fieldset>
      )}

      {error && (
        <div className="user-app-rebind-error">
          <Alert type="error" showIcon title={error} />
        </div>
      )}
    </Modal>
  );
}

export function RebindUserAppModal({
  open,
  currentAgentName,
  targetAgentName,
  enabling = false,
  confirmLoading,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly currentAgentName: string;
  readonly targetAgentName: string;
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
              {" → "}
              <strong>{targetAgentName}</strong>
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
