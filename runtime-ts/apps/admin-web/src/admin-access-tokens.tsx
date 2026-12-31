import type { CliDelegatedScope } from "@hoox/protocol";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AdminApiError } from "./api.js";
import type {
  AdminAccessTokenApiContract,
  AdminAccessTokenDto,
  AdminAccessTokenStatus,
} from "./control-api.js";
import { useAdminCopy } from "./i18n/copy.js";
import { adminNotice, useAdminNotice } from "./i18n/notice.js";
import { PlatformDate } from "./platform-page.js";

const delegatedScopeLabels = {
  "external-tools:write": "cliLoginPublishMcpTools",
  "skill:publish": "cliLoginPublishSkills",
  "model-providers:write": "cliLoginConfigureModels",
  "user-app-runs:read": "cliLoginReadUserAppRuns",
  "validation-artifacts:read": "cliLoginReadValidationArtifacts",
  "user-app:write": "cliLoginConfigureUserApp",
} as const satisfies Record<CliDelegatedScope, string>;

const delegatedScopeShortLabels = {
  "external-tools:write": "scopeShortMcp",
  "skill:publish": "scopeShortSkills",
  "model-providers:write": "scopeShortModels",
  "user-app-runs:read": "scopeShortUserAppRuns",
  "validation-artifacts:read": "scopeShortArtifacts",
  "user-app:write": "scopeShortUserApp",
} as const satisfies Record<CliDelegatedScope, string>;

export function AdminAccessTokensPage({ api }: { readonly api: AdminAccessTokenApiContract }) {
  const { t } = useAdminCopy();
  const [params, setParams] = useSearchParams();
  const cliCode = params.get("cli-code");
  const formId = useId();
  const [creating, setCreating] = useState(false);
  const [tokens, setTokens] = useState<readonly AdminAccessTokenDto[]>([]);
  const [status, setStatus] = useState<AdminAccessTokenStatus>("active");
  const [cursors, setCursors] = useState<readonly (string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [name, setName] = useState("");
  const [read, setRead] = useState(true);
  const [write, setWrite] = useState(false);
  const [manualWorkflow, setManualWorkflow] = useState(false);
  const [oneTimeToken, setOneTimeToken] = useState("");
  const requestSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useAdminNotice("");

  const reload = useCallback(
    async (filter: AdminAccessTokenStatus, cursor: string | null) => {
      const sequence = ++requestSequence.current;
      setLoading(true);
      try {
        const page = await api.listAccessTokens({
          status: filter,
          ...(cursor === null ? {} : { cursor }),
        });
        if (sequence !== requestSequence.current) return;
        setTokens(page.items);
        setNextCursor(page.nextCursor);
      } catch {
        if (sequence === requestSequence.current) setError(adminNotice("adminTokensLoadError"));
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [api, setError],
  );

  useEffect(() => {
    void reload(status, cursors[pageIndex] ?? null);
  }, [cursors, pageIndex, reload, status]);

  useEffect(() => {
    const expirations = tokens
      .filter((token) => token.revokedAt === null)
      .map((token) => Date.parse(token.expiresAt))
      .filter((expiresAt) => Number.isFinite(expiresAt) && expiresAt > now);
    if (expirations.length === 0) return;
    const nextExpiration = Math.min(...expirations);
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(nextExpiration - now, 60_000)),
    );
    return () => clearTimeout(timer);
  }, [now, tokens]);

  const create = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || (!read && !write)) return;
    setBusy(true);
    setError("");
    try {
      const scopes = [
        ...(read || write ? (["agent-config:read"] as const) : []),
        ...(write ? (["agent-config:write"] as const) : []),
      ];
      const result = await api.createAccessToken({
        name: name.trim(),
        scopes,
        ...(write && manualWorkflow ? { workflow: true } : {}),
      });
      setOneTimeToken(result.token);
      setName("");
      setStatus("active");
      setCursors([null]);
      setPageIndex(0);
      await reload("active", null);
    } catch (error) {
      setError(
        adminNotice(
          error instanceof AdminApiError && error.status === 409
            ? "tokenQuotaError"
            : "tokenCreateError",
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: AdminAccessTokenDto) => {
    if (busy || token.revokedAt !== null || !window.confirm(t("revokeTokenConfirm", token.name)))
      return;
    setBusy(true);
    setError("");
    try {
      await api.revokeAccessToken(token.id);
      await reload(status, cursors[pageIndex] ?? null);
    } catch {
      setError(adminNotice("tokenRevokeError"));
    } finally {
      setBusy(false);
    }
  };

  const selectStatus = (nextStatus: AdminAccessTokenStatus) => {
    setStatus(nextStatus);
    setCursors([null]);
    setPageIndex(0);
  };

  const nextPage = () => {
    if (nextCursor === null) return;
    setCursors((current) => [...current.slice(0, pageIndex + 1), nextCursor]);
    setPageIndex((current) => current + 1);
  };

  return (
    <section className="admin-page access-token-page" aria-label={t("adminAccessTokens")}>
      <header className="admin-page-head">
        <div>
          <h1>{t("adminAccessTokens")}</h1>
          <p className="admin-head-meta">{t("tokenIdleExpiration")}</p>
        </div>
        <Button
          type={creating ? "default" : "primary"}
          aria-expanded={creating}
          onClick={() => setCreating(!creating)}
        >
          {creating ? t("hideForm") : t("newToken")}
        </Button>
      </header>
      <section className="admin-card credential-create" hidden={!creating}>
        <Typography.Paragraph>
          {t("adminTokensCliHelp", " ")}
          <a
            href="https://github.com/hooxing/hoox/blob/main/docs/reference/cli.md"
            target="_blank"
            rel="noreferrer"
          >
            {t("cliReferences")}
          </a>
          。
        </Typography.Paragraph>
        <Typography.Paragraph>{t("tokenIdleExpiration")}</Typography.Paragraph>
        <form className="agent-fields" onSubmit={(event) => void create(event)}>
          <div className="credential-form-fields">
            <label className="agent-field" htmlFor={`${formId}-name`}>
              {t("name")}
              <Input
                id={`${formId}-name`}
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          </div>
          <fieldset className="credential-scopes">
            <legend>{t("scope")}</legend>
            <div className="credential-scope-options">
              <Checkbox
                checked={read || write}
                disabled={write}
                onChange={(event) => setRead(event.target.checked)}
              >
                {t("agentConfigurationRead")}
              </Checkbox>
              <Checkbox checked={write} onChange={(event) => setWrite(event.target.checked)}>
                {t("agentConfigurationWriteIncludesReading")}
              </Checkbox>
              <Checkbox
                checked={manualWorkflow && write}
                disabled={!write}
                onChange={(event) => setManualWorkflow(event.target.checked)}
              >
                {t("cliLoginWorkflowScope")}
              </Checkbox>
            </div>
          </fieldset>
          <Button
            className="credential-submit"
            type="primary"
            htmlType="submit"
            loading={busy}
            disabled={!name.trim() || (!read && !write)}
          >
            {t("createToken")}
          </Button>
        </form>
      </section>
      {error && <Alert type="error" showIcon title={error} />}
      {cliCode && (
        <CliLoginAuthorization
          key={cliCode}
          code={cliCode}
          api={api}
          close={() => {
            const next = new URLSearchParams(params);
            next.delete("cli-code");
            setParams(next, { replace: true });
            void reload(status, cursors[pageIndex] ?? null);
          }}
        />
      )}
      {oneTimeToken && (
        <Modal
          open
          title={t("copyTokenNow")}
          onCancel={() => setOneTimeToken("")}
          footer={
            <Button type="primary" onClick={() => setOneTimeToken("")}>
              {t("savedCloseToken")}
            </Button>
          }
        >
          <p>{t("tokenShownOnce")}</p>
          <Typography.Paragraph style={{ overflowWrap: "anywhere" }}>
            <code>{oneTimeToken}</code>
          </Typography.Paragraph>
        </Modal>
      )}
      <Card>
        <Space orientation="vertical" style={{ display: "flex", minWidth: 0 }}>
          <Select<AdminAccessTokenStatus>
            aria-label={t("tokenStatusFilter")}
            value={status}
            onChange={selectStatus}
            options={[
              { value: "active", label: t("statusActive") },
              { value: "expired", label: t("expired") },
              { value: "revoked", label: t("revoked") },
            ]}
          />
          <Table
            loading={loading}
            rowKey="id"
            dataSource={tokens}
            pagination={false}
            size="middle"
            scroll={{ x: 720 }}
            locale={{ emptyText: t("noMatchingTokens") }}
            columns={[
              {
                title: t("name"),
                dataIndex: "name",
                width: 200,
                onCell: () => ({ style: { overflowWrap: "anywhere" } }),
              },
              {
                title: t("permissionScope"),
                render: (_, token) => {
                  const shortItems = [
                    token.scopes.includes("agent-config:write")
                      ? t("scopeShortConfigWrite")
                      : t("scopeShortConfigRead"),
                    ...(token.delegatedScopes?.map((scope) =>
                      t(delegatedScopeShortLabels[scope]),
                    ) ?? []),
                  ];
                  const fullItems = [
                    token.scopes.includes("agent-config:write")
                      ? t("agentConfigurationWriteIncludesReading")
                      : t("agentConfigurationRead"),
                    ...(token.delegatedScopes?.map((scope) => t(delegatedScopeLabels[scope])) ??
                      []),
                  ];
                  const shown = shortItems.slice(0, 2);
                  const hiddenCount = shortItems.length - shown.length;
                  return (
                    <Space wrap size={[4, 4]}>
                      {shown.map((label) => (
                        <Tag key={label}>{label}</Tag>
                      ))}
                      {hiddenCount > 0 && (
                        <Tooltip title={fullItems.join(" / ")} trigger={["hover", "focus"]}>
                          <Tag tabIndex={0}>{t("tokenMoreScopes", hiddenCount)}</Tag>
                        </Tooltip>
                      )}
                    </Space>
                  );
                },
              },
              {
                title: t("lastUsedRecently"),
                width: 175,
                render: (_, token) => <PlatformDate value={token.lastUsedAt} showTime />,
              },
              {
                title: t("validUntil"),
                width: 185,
                render: (_, token) => (
                  <>
                    <PlatformDate value={token.expiresAt} showTime />
                    <div className="credential-expiry-note">
                      {token.revokedAt !== null ? (
                        <>
                          {t("tokenRevokedAt")}
                          <PlatformDate value={token.revokedAt} showTime />
                        </>
                      ) : Date.parse(token.expiresAt) <= now ? (
                        <Tag color="warning">{t("expired")}</Tag>
                      ) : (
                        !token.autoRenew && t("tokenFixedExpiration")
                      )}
                    </div>
                  </>
                ),
              },
              {
                title: t("actions"),
                align: "right",
                width: 84,
                render: (_, token) => (
                  <Button
                    type="link"
                    danger
                    disabled={
                      busy || token.revokedAt !== null || Date.parse(token.expiresAt) <= now
                    }
                    onClick={() => void revoke(token)}
                  >
                    {t("revoke")}
                  </Button>
                ),
              },
            ]}
          />
          <nav aria-label={t("tokenPagination")}>
            <Space wrap>
              <Button
                disabled={busy || pageIndex === 0}
                onClick={() => setPageIndex((current) => Math.max(0, current - 1))}
              >
                {t("previousPage")}
              </Button>
              <Typography.Text>{t("page", pageIndex + 1)}</Typography.Text>
              <Button disabled={busy || nextCursor === null} onClick={nextPage}>
                {t("nextPage")}
              </Button>
            </Space>
          </nav>
        </Space>
      </Card>
    </section>
  );
}

function CliLoginAuthorization({
  code,
  api,
  close,
}: {
  readonly code: string;
  readonly api: AdminAccessTokenApiContract;
  readonly close: () => void;
}) {
  const { t } = useAdminCopy();
  const [request, setRequest] =
    useState<Awaited<ReturnType<AdminAccessTokenApiContract["inspectCliLogin"]>>>();
  const [writeAccess, setWriteAccess] = useState(true);
  const [workflow, setWorkflow] = useState(true);
  const [delegatedScopes, setDelegatedScopes] = useState<readonly CliDelegatedScope[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  useEffect(() => {
    if (!/^[A-HJ-NP-Z2-9]{8}$/u.test(code)) {
      setFailed(true);
      return;
    }
    let active = true;
    void api.inspectCliLogin(code).then(
      (result) => {
        if (active) setRequest(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, code]);
  async function authorize() {
    setBusy(true);
    setFailed(false);
    try {
      const workspaceId = writeAccess && workflow ? request?.workspaceId : undefined;
      if (workspaceId === undefined) await api.approveCliLogin(code, writeAccess);
      else await api.approveCliLogin(code, writeAccess, workspaceId, delegatedScopes);
      setAuthorized(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title={t("cliLoginAuthorize")}
      onCancel={close}
      footer={[
        <Button key="close" onClick={close}>
          {authorized ? t("close") : t("cancel")}
        </Button>,
        !authorized && (
          <Button
            key="authorize"
            type="primary"
            disabled={!request || failed}
            loading={busy}
            onClick={() => void authorize()}
          >
            {t("cliLoginAuthorize")}
          </Button>
        ),
      ]}
    >
      {authorized ? (
        <Alert type="success" showIcon title={t("cliLoginAuthorized")} />
      ) : (
        <Space orientation="vertical">
          <p>{t("cliLoginMatchCode", code)}</p>
          {request && (
            <>
              <h3>{request.name}</h3>
              <p>
                {t("cliLoginRequestExpires")} <PlatformDate value={request.expiresAt} showTime />
              </p>
              <p>{t("cliLoginCredentialInfo")}</p>
              <Checkbox
                checked={writeAccess}
                onChange={(event) => setWriteAccess(event.target.checked)}
              >
                {t("agentConfigurationWriteIncludesReading")}
              </Checkbox>
              {request.workspaceId && (
                <Checkbox
                  checked={workflow && writeAccess}
                  disabled={!writeAccess}
                  onChange={(event) => setWorkflow(event.target.checked)}
                >
                  {t("cliLoginWorkflowScope")}
                </Checkbox>
              )}
              {request.delegatedScopes?.map((scope) => (
                <Checkbox
                  key={scope}
                  disabled={!writeAccess || !workflow}
                  checked={writeAccess && workflow && delegatedScopes.includes(scope)}
                  onChange={({ target }) =>
                    setDelegatedScopes((selected) =>
                      target.checked
                        ? [...selected, scope]
                        : selected.filter((item) => item !== scope),
                    )
                  }
                >
                  {t(delegatedScopeLabels[scope])}
                </Checkbox>
              ))}
              <Alert type="info" showIcon title={t("cliLoginConversationNotice")} />
            </>
          )}
          {failed && <Alert type="error" showIcon title={t("cliLoginUnavailable")} />}
        </Space>
      )}
    </Modal>
  );
}
