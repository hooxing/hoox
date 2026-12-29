import { AdminApiError, isWriteDiscarded } from "./api.js";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, Modal, Space } from "antd";
import { useEffect, useState } from "react";
import type { AgentDefinitionApiContract } from "./control-api.js";
import { useAdminCopy } from "./i18n/copy.js";

export interface AgentCliMenuAction {
  readonly key: "assign" | "revoke";
  readonly label: string;
  readonly trigger: () => void;
}

export function AgentCliControls({
  api,
  id,
  generation,
  sessionScope,
  publication,
  writeLocked,
  liveInUserApp,
  hideButtons = false,
  onActionsChange,
  onChanged,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly id: string;
  readonly generation: number;
  readonly sessionScope: string;
  readonly publication?: { id: string; close(): void } | undefined;
  readonly writeLocked: boolean;
  /** 用户端设置尚未读到时为 undefined，文案按两种情况说明。 */
  readonly liveInUserApp: boolean | undefined;
  readonly hideButtons?: boolean | undefined;
  readonly onActionsChange?: ((actions: readonly AgentCliMenuAction[]) => void) | undefined;
  readonly onChanged: () => Promise<unknown>;
}) {
  const { t } = useAdminCopy();
  const [ownershipAction, setOwnershipAction] = useState<"assign" | "revoke">();
  const ownership = useQuery({
    queryKey: ["agent-cli-ownership", sessionScope, id, generation],
    queryFn: () => api.readAgentCliOwnership?.(id),
    enabled: api.readAgentCliOwnership !== undefined,
    retry: false,
    gcTime: 0,
  });
  const pending = useQuery({
    queryKey: ["agent-cli-publication", sessionScope, id, publication?.id],
    queryFn: () => api.readCliAgentPublication?.(id, publication?.id ?? ""),
    enabled: publication !== undefined && api.readCliAgentPublication !== undefined,
    retry: false,
    gcTime: 0,
  });
  const changeOwnership = useMutation({
    mutationFn: async (action: "assign" | "revoke") => {
      await api.setAgentCliOwnership?.(id, action === "assign", generation);
    },
    onSuccess: async () => {
      setOwnershipAction(undefined);
      await onChanged();
    },
  });
  const confirm = useMutation({
    mutationFn: async (requestId: string) => {
      await api.confirmCliAgentPublication?.(id, requestId);
    },
    // 确认失败多半是弹窗打开期间过期或状态变化，重读以说明原因。
    onError: () => pending.refetch(),
    onSuccess: async () => {
      publication?.close();
      await onChanged();
    },
  });
  const grant = ownership.data?.access;
  const resetOwnership = changeOwnership.reset;
  useEffect(() => {
    if (!onActionsChange) return;
    if (grant === undefined || !api.setAgentCliOwnership) {
      onActionsChange([]);
      return;
    }
    const items: AgentCliMenuAction[] = [];
    if (grant !== "mine") {
      items.push({
        key: "assign",
        label: t("assignAgentCli"),
        trigger: () => {
          resetOwnership();
          setOwnershipAction("assign");
        },
      });
    }
    if (grant !== "unassigned") {
      items.push({
        key: "revoke",
        label: t("revokeAgentCli"),
        trigger: () => {
          resetOwnership();
          setOwnershipAction("revoke");
        },
      });
    }
    onActionsChange(items);
  }, [api.setAgentCliOwnership, grant, onActionsChange, resetOwnership, t]);
  return (
    <>
      {!hideButtons && grant !== undefined && api.setAgentCliOwnership && (
        <Space wrap>
          {grant !== "mine" && (
            <Button
              disabled={writeLocked}
              onClick={() => {
                changeOwnership.reset();
                setOwnershipAction("assign");
              }}
            >
              {t("assignAgentCli")}
            </Button>
          )}
          {grant !== "unassigned" && (
            <Button
              disabled={writeLocked}
              onClick={() => {
                changeOwnership.reset();
                setOwnershipAction("revoke");
              }}
            >
              {t("revokeAgentCli")}
            </Button>
          )}
        </Space>
      )}
      <Modal
        open={ownershipAction !== undefined}
        title={t(ownershipAction === "assign" ? "assignAgentCli" : "revokeAgentCli")}
        okText={t("confirm")}
        cancelText={t("cancel")}
        confirmLoading={changeOwnership.isPending}
        okButtonProps={{ disabled: writeLocked }}
        onCancel={() => setOwnershipAction(undefined)}
        onOk={() => {
          if (ownershipAction && !writeLocked) changeOwnership.mutate(ownershipAction);
        }}
      >
        <p>
          {t(
            ownershipAction === "assign"
              ? liveInUserApp === undefined
                ? "assignAgentCliPublishUnknown"
                : liveInUserApp
                  ? "assignAgentCliPublishLive"
                  : "assignAgentCliPublishDirect"
              : "revokeAgentCliDescription",
          )}
        </p>
        {changeOwnership.isError && !isWriteDiscarded(changeOwnership.error) && (
          <Alert type="error" title={t("changeAgentCliFailed")} />
        )}
      </Modal>
      <Modal
        open={publication !== undefined}
        title={t("confirmCliPublication")}
        okText={t("confirm")}
        cancelText={t("cancel")}
        okButtonProps={{
          disabled:
            writeLocked ||
            pending.data === undefined ||
            pending.data.unavailable !== undefined ||
            pending.isError ||
            api.confirmCliAgentPublication === undefined,
        }}
        confirmLoading={confirm.isPending}
        onCancel={() => publication?.close()}
        onOk={() => {
          if (!writeLocked && publication && pending.data) confirm.mutate(publication.id);
        }}
      >
        {pending.data && (
          <p>
            {t(
              "confirmCliPublicationDescription",
              pending.data.displayName,
              pending.data.currentVersion,
              pending.data.targetVersion,
            )}
          </p>
        )}
        {pending.isLoading && <p>{t("loadingAgents")}</p>}
        {pending.data?.reason && <p>{t("agentPublicationReasonNote", pending.data.reason)}</p>}
        {pending.data?.unavailable ? (
          <Alert
            type="warning"
            title={t(
              pending.data.unavailable === "expired"
                ? "cliPublicationExpired"
                : "cliPublicationChanged",
              pending.data.targetVersion,
            )}
          />
        ) : pending.error instanceof AdminApiError && pending.error.status === 404 ? (
          <Alert type="warning" title={t("cliPublicationNotYours")} />
        ) : (
          (pending.isError || (confirm.isError && !isWriteDiscarded(confirm.error))) && (
            <Alert type="error" title={t("cliPublicationUnavailable")} />
          )
        )}
      </Modal>
    </>
  );
}
