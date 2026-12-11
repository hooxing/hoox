import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { useAdminCopy } from "./i18n/copy.js";
import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Select, Space, Typography } from "antd";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PageActionTarget } from "./platform-page.js";
import { integrationApi, type IntegrationApi } from "./integration-api.js";

function resolvePublicApiOrigin(): string {
  const origin = typeof window !== "undefined" ? window.location?.origin : undefined;
  if (origin && /^https?:\/\/[^/\s]+$/iu.test(origin)) {
    return `${origin}/api`;
  }
  return "https://your-hoox.example/api";
}

export function IntegrationTenant({
  title,
  children,
  api = integrationApi,
}: {
  readonly title: string;
  readonly api?: IntegrationApi;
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
      setCopyStatus(t("copied2"));
    } catch {
      setCopyStatus(t("pleaseCopyItManually"));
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
  const toolbar = (
    <div className="integration-toolbar">
      {tenantError && <Alert type="error" title={t("somethingWentWrongPleaseTry18")} />}
      <div className="agent-field integration-tenant-field">
        <label htmlFor={selectId}>{t("space")}</label>
        <Select
          id={selectId}
          aria-label={t("selectSpace")}
          showSearch={{ optionFilterProp: "label" }}
          value={tenant || null}
          loading={tenantLoading}
          disabled={tenantLoading || tenants.length === 0}
          placeholder={
            tenantLoading
              ? t("readingSpace")
              : tenants.length
                ? t("pleaseSelectSpace")
                : t("unmanageableSpace")
          }
          options={tenants.map((item) => ({
            value: item.tenantId,
            label: `${item.displayName} (${item.tenantId})${item.isDefault ? t("introductionOfPersonalSpaceFor") : item.kind === "personal" ? t("personalSpace") : t("teamspace")}`,
          }))}
          onChange={(space) => {
            setTenant(space);
            setCreating(false);
          }}
          className="integration-tenant-select"
        />
      </div>
      {!tenantError && !tenant && tenants.length > 0 && (
        <Alert type="info" title={t("thisExampleDoesNotMark")} />
      )}
      <details className="integration-reference">
        <summary>{t("accessDescription")}</summary>
        {title === "API Key" ? (
          <>
            <Typography.Paragraph>
              {t("apiKeyIsUsedTo")}
              <code>{apiOrigin}</code>
              {t("seeForDetails", " ")}
              <a
                href="https://github.com/hooxing/hoox/blob/main/docs/reference/public-api.md"
                target="_blank"
                rel="noreferrer"
              >
                {t("apiReferences")}
              </a>
              。
            </Typography.Paragraph>
            <div className="integration-curl-box">
              <code className="integration-curl-code">{exampleCurl}</code>
              <Button
                size="small"
                icon={copyStatus === t("copied2") ? <CheckOutlined /> : <CopyOutlined />}
                onClick={copyExampleCurl}
              >
                {copyStatus}
              </Button>
            </div>
          </>
        ) : (
          <Typography.Paragraph>
            {t("webhookInformsYourSystemWhen", " ")}
            <a
              href="https://github.com/hooxing/hoox/blob/main/docs/reference/webhooks.md"
              target="_blank"
              rel="noreferrer"
            >
              {t("webhookReferences")}
            </a>
            。
          </Typography.Paragraph>
        )}
        <Typography.Paragraph type="secondary">{t("thePersonalSpaceOfThe")}</Typography.Paragraph>
        {tenant && (
          <Typography.Paragraph>
            {t("currentSpace")}
            {selected?.displayName ?? t("unknownSpace")} <code>{tenant}</code>
          </Typography.Paragraph>
        )}
      </details>
    </div>
  );
  return (
    <div className="admin-page integration-page">
      <header className="admin-page-head">
        <div>
          <h1>{title}</h1>
          <p className="admin-head-meta">
            {title === "API Key"
              ? t("manageBackendServicesAndScript")
              : t("informYourSystemWhenYour")}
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
            {creating ? t("putTheFormsIn") : title === "API Key" ? t("newApiKey") : t("addWebhook")}
          </Button>
        </div>
      </header>
      {tenant ? (
        <section key={tenant} aria-label={t("space2", tenant)}>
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
      if (scope.current) setError(adminNotice("somethingWentWrongPleaseTry19"));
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
      if (scope.current)
        setError(errorNotice(reason, adminNotice("somethingWentWrongPleaseTry17")));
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
    <Card title={t("oneTimeSupportingEvidence")}>
      <p>{t("pleaseCopyImmediatelyAndSave")}</p>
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
          {t("copyDocuments")}
        </Button>
        <Button onClick={dismiss}>{t("savedClosed")}</Button>
      </Space>
      {error && <Alert type="error" title={t("failedToCopyPleaseCopy")} />}
    </Card>
  );
}
