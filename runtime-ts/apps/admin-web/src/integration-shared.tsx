import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Select, Space, Typography } from "antd";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { type AdminTranslate, useAdminCopy, zh } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { CopyIdButton } from "./identifier.js";
import {
  type IntegrationApi,
  type IntegrationTenantDto,
  integrationApi,
} from "./integration-api.js";
import { PageActionTarget } from "./platform-page.js";

function resolvePublicApiOrigin(): string {
  const origin = typeof window !== "undefined" ? window.location?.origin : undefined;
  if (origin && /^https?:\/\/[^/\s]+$/iu.test(origin)) {
    return `${origin}/api`;
  }
  return "https://your-hoox.example/api";
}

function workspaceName(workspace: IntegrationTenantDto | undefined, t: AdminTranslate): string {
  const name = workspace?.displayName.trim();
  return name && name !== workspace?.tenantId ? name : t("unknownWorkspace");
}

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
  const selected = tenants.find((item) => item.tenantId === tenant);
  const selectedName = workspaceName(selected, t);
  const toolbar = (
    <div className="integration-toolbar">
      {tenantError && <Alert type="error" title={t("workspacesLoadError")} />}
      <div className="agent-field integration-tenant-field">
        <label htmlFor={selectId}>{t("workspace")}</label>
        <div className="integration-tenant-choice">
          <Select
            id={selectId}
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
            options={tenants.map((item) => ({
              value: item.tenantId,
              label: `${workspaceName(item, t)}${t === zh ? "" : " "}${item.isDefault ? t("initialAdminWorkspaceParen") : item.kind === "personal" ? t("personalWorkspaceParen") : t("teamWorkspaceParen")}`,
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
  const [busy, setBusy] = useState(true);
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
  return { items, secret, error, busy, refresh, run, dismissSecret: () => setSecret(undefined) };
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
