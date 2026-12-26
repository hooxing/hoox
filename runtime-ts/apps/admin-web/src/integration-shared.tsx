import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Modal, Select, Space, Typography } from "antd";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { useAdminCopy, zh } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { CopyIdButton } from "./identifier.js";
import { type IntegrationApi, integrationApi } from "./integration-api.js";
import { PageActionTarget } from "./platform-page.js";

import { resolvePublicApiOrigin } from "./site-route.js";
import { workspaceOptions, workspacePopupClassNames } from "./workspace-label.js";

export function IntegrationTenant({
  kind,
  children,
  navigation,
  api = integrationApi,
}: {
  readonly kind: "api-keys" | "webhooks";
  readonly api?: IntegrationApi;
  readonly navigation?: ReactNode;
  readonly children: (tenant: string, toolbar: ReactNode, creating: boolean) => ReactNode;
}) {
  const { t } = useAdminCopy();
  const selectId = useId();
  const [headerAction, setHeaderAction] = useState<HTMLDivElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [tenant, setTenant] = useState("");
  const [tenants, setTenants] = useState<Awaited<ReturnType<IntegrationApi["listTenants"]>>>([]);
  const [tenantError, setTenantError] = useState(false);
  const [tenantLoading, setTenantLoading] = useState(true);
  const [copyStatus, setCopyStatus] = useState(t("copyExample"));
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);
  const apiOrigin = resolvePublicApiOrigin();
  const exampleCurl = `curl -H 'Authorization: Bearer $HOOX_API_KEY' ${apiOrigin}/v1/agents`;
  const copyExampleCurl = async () => {
    try {
      await navigator.clipboard.writeText(exampleCurl);
      setCopyStatus(t("copied"));
    } catch {
      setCopyStatus(t("copyManually"));
    }
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopyStatus(t("copyExample")), 2000);
  };
  useEffect(() => {
    let active = true;
    setTenantLoading(true);
    void api
      .listTenants()
      .then((items) => {
        if (!active) return;
        setTenants(items);
        setTenant(items.find((item) => item.isDefault)?.tenantId ?? "");
        setTenantError(false);
      })
      .catch(() => {
        if (active) setTenantError(true);
      })
      .finally(() => {
        if (active) setTenantLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);
  const options = workspaceOptions(tenants, t);
  const selectedName =
    options.find((item) => item.value === tenant)?.label ?? t("unknownWorkspace");
  const toolbar = (
    <div className="integration-toolbar">
      {tenantError && <Alert type="error" title={t("workspacesLoadError")} />}
      <div className="agent-field integration-tenant-field">
        <label htmlFor={selectId}>{t("workspace")}</label>
        <div className="integration-tenant-choice">
          <Select
            id={selectId}
            classNames={workspacePopupClassNames}
            aria-label={t("selectWorkspace")}
            showSearch={{ optionFilterProp: "label" }}
            value={tenant || null}
            loading={tenantLoading}
            disabled={tenantLoading || tenants.length === 0}
            placeholder={
              tenantLoading
                ? t("loadingWorkspaces")
                : tenants.length
                  ? t("selectWorkspacePrompt")
                  : t("noManageableWorkspaces")
            }
            options={options.map(({ value, label, tenant: item }) => ({
              value,
              label: `${label}${t === zh ? "" : " "}${item.isDefault ? t("initialAdminWorkspaceParen") : item.kind === "personal" ? t("personalWorkspaceParen") : t("teamWorkspaceParen")}`,
            }))}
            labelRender={() => selectedName}
            onChange={(space) => {
              setTenant(space);
              setCreating(false);
            }}
            className="integration-tenant-select"
          />
          {tenant && <CopyIdButton value={tenant} label={t("copyWorkspaceId")} />}
        </div>
      </div>
      {!tenantError && !tenant && tenants.length > 0 && (
        <Alert type="info" title={t("noDefaultWorkspace")} />
      )}
      <details className="integration-reference">
        <summary>{t("integrationNotes")}</summary>
        {kind === "api-keys" ? (
          <>
            <Typography.Paragraph>
              {t("apiKeyIntroPrefix")}
              <code>{apiOrigin}</code>
              {t("seeDetailsSuffix", " ")}
              <a
                href="https://github.com/hooxing/hoox/blob/main/docs/reference/public-api.md"
                target="_blank"
                rel="noreferrer"
              >
                {t("apiReference")}
              </a>
              {t === zh ? "。" : "."}
            </Typography.Paragraph>
            <div className="integration-curl-box">
              <code className="integration-curl-code">{exampleCurl}</code>
              <Button
                size="small"
                icon={copyStatus === t("copied") ? <CheckOutlined /> : <CopyOutlined />}
                onClick={copyExampleCurl}
              >
                {copyStatus}
              </Button>
            </div>
          </>
        ) : (
          <Typography.Paragraph>
            {t("webhookIntro", " ")}
            <a
              href="https://github.com/hooxing/hoox/blob/main/docs/reference/webhooks.md"
              target="_blank"
              rel="noreferrer"
            >
              {t("webhookReference")}
            </a>
            {t === zh ? "。" : "."}
          </Typography.Paragraph>
        )}
        <Typography.Paragraph type="secondary">{t("workspaceDefaultHint")}</Typography.Paragraph>
        {tenant && (
          <Typography.Paragraph>
            {t("currentWorkspaceColon")}
            {selectedName}
          </Typography.Paragraph>
        )}
      </details>
    </div>
  );
  return (
    <div className="admin-page integration-page">
      <header className="admin-page-head">
        <div>
          <h1>
            {t(
              navigation
                ? "apiAccessTitle"
                : kind === "api-keys"
                  ? "apiKeysTitle"
                  : "webhooksTitle",
            )}
          </h1>
          <p className="admin-head-meta">
            {t(kind === "api-keys" ? "apiKeysSubtitle" : "webhooksSubtitle")}
          </p>
        </div>
        <div className="admin-head-actions">
          <div ref={setHeaderAction} />
          <Button
            type={creating ? "default" : "primary"}
            disabled={!tenant}
            aria-expanded={creating}
            onClick={() => setCreating(!creating)}
          >
            {t(creating ? "hideForm" : kind === "api-keys" ? "newApiKey" : "addWebhook")}
          </Button>
        </div>
      </header>
      {navigation}
      {tenant ? (
        <section key={tenant} aria-label={t("workspaceN", selectedName)}>
          <PageActionTarget.Provider value={headerAction}>
            {children(tenant, toolbar, creating)}
          </PageActionTarget.Provider>
        </section>
      ) : (
        <section className="admin-card">{toolbar}</section>
      )}
    </div>
  );
}

export function useIntegrationItems<T>(load: () => Promise<readonly T[]>) {
  const [items, setItems] = useState<readonly T[]>([]);
  const [secret, setSecret] = useState<string>();
  const [error, setError] = useAdminNotice();
  const [confirmError, setConfirmError] = useAdminNotice();
  const [busy, setBusy] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const confirmInFlight = useRef(false);
  const active = useRef({ current: false });
  const refresh = useCallback(async () => {
    const scope = active.current;
    setBusy(true);
    setError(undefined);
    try {
      const next = await load();
      if (scope.current) setItems(next);
    } catch {
      if (scope.current) setError(adminNotice("listRefreshError"));
    } finally {
      if (scope.current) setBusy(false);
    }
  }, [load, setError]);
  useEffect(() => {
    const scope = { current: true };
    active.current = scope;
    void refresh();
    return () => {
      scope.current = false;
    };
  }, [refresh]);
  async function run(action: () => Promise<string | undefined>) {
    const scope = active.current;
    setBusy(true);
    setSecret(undefined);
    setError(undefined);
    try {
      const value = await action();
      if (!scope.current) return;
      setSecret(value);
      await refresh();
    } catch (reason) {
      if (scope.current) setError(errorNotice(reason, adminNotice("outcomeUnconfirmed")));
    } finally {
      if (scope.current) setBusy(false);
    }
  }
  async function runConfirmed(
    action: () => Promise<string | undefined>,
    onSuccess?: () => void,
  ): Promise<boolean> {
    if (confirmInFlight.current) return false;
    const scope = active.current;
    confirmInFlight.current = true;
    setConfirming(true);
    setBusy(true);
    setConfirmError(undefined);
    setSecret(undefined);
    let value: string | undefined;
    try {
      value = await action();
    } catch (reason) {
      confirmInFlight.current = false;
      if (scope.current) {
        setConfirmError(errorNotice(reason, adminNotice("outcomeUnconfirmed")));
        setConfirming(false);
        setBusy(false);
      }
      return false;
    }
    confirmInFlight.current = false;
    if (!scope.current) return false;
    setConfirming(false);
    setSecret(value);
    onSuccess?.();
    await refresh();
    return true;
  }
  return {
    items,
    secret,
    error,
    confirmError,
    busy,
    confirming,
    refresh,
    run,
    runConfirmed,
    clearConfirmError: () => setConfirmError(undefined),
    dismissSecret: () => setSecret(undefined),
  };
}

export function IntegrationConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  submitting,
  error,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly submitting: boolean;
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useAdminCopy();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // 默认把焦点放在「取消」，避免打开后误按回车直接触发高风险操作。
    cancelRef.current?.focus();
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);
  const close = () => {
    if (!submitting) onCancel();
  };
  return (
    <Modal
      open={open}
      destroyOnHidden
      title={title}
      closable={!submitting}
      mask={{ closable: !submitting }}
      keyboard={!submitting}
      onCancel={close}
      afterOpenChange={(visible) => {
        if (visible) cancelRef.current?.focus();
      }}
      footer={[
        <Button key="cancel" ref={cancelRef} autoFocus disabled={submitting} onClick={close}>
          {t("cancel")}
        </Button>,
        <Button
          key="confirm"
          type="primary"
          danger
          loading={submitting}
          disabled={submitting}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>,
      ]}
    >
      <div className="user-app-modal-body">
        <p>{description}</p>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}

export function IntegrationSecret({
  value,
  dismiss,
}: {
  readonly value: string;
  readonly dismiss: () => void;
}) {
  const { t } = useAdminCopy();
  const [error, setError] = useState(false);
  return (
    <Card title={t("oneTimeCredential")}>
      <p>{t("oneTimeCredentialNote")}</p>
      <Typography.Paragraph style={{ overflowWrap: "anywhere" }}>
        <code>{value}</code>
      </Typography.Paragraph>
      <Space>
        <Button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
            } catch {
              setError(true);
            }
          }}
        >
          {t("copyCredential")}
        </Button>
        <Button onClick={dismiss}>{t("savedClose")}</Button>
      </Space>
      {error && <Alert type="error" title={t("copyFailedManual")} />}
    </Card>
  );
}
