import { adminNotice, useAdminNotice } from "./i18n/notice.js";
import { useAdminCopy } from "./i18n/copy.js";
import { PlatformDate } from "./platform-page.js";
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
  Typography,
} from "antd";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  AdminAccessTokenApiContract,
  AdminAccessTokenDto,
  AdminAccessTokenStatus,
} from "./control-api.js";

export function AdminAccessTokensPage({ api }: { readonly api: AdminAccessTokenApiContract }) {
  const { t } = useAdminCopy();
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
  const [expiryDays, setExpiryDays] = useState("90");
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
        if (sequence === requestSequence.current)
          setError(adminNotice("somethingWentWrongPleaseTry"));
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
        expiresAt: new Date(Date.now() + Number(expiryDays) * 86_400_000).toISOString(),
      });
      setOneTimeToken(result.token);
      setName("");
      setStatus("active");
      setCursors([null]);
      setPageIndex(0);
      await reload("active", null);
    } catch {
      setError(adminNotice("somethingWentWrongPleaseTry2"));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: AdminAccessTokenDto) => {
    if (busy || token.revokedAt !== null || !window.confirm(t("undo", token.name))) return;
    setBusy(true);
    setError("");
    try {
      await api.revokeAccessToken(token.id);
      await reload(status, cursors[pageIndex] ?? null);
    } catch {
      setError(adminNotice("undoingTheMedalsPleaseRefresh"));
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
          <p className="admin-head-meta">{t("managesTheEvidenceUsedFor")}</p>
        </div>
        <Button
          type={creating ? "default" : "primary"}
          aria-expanded={creating}
          onClick={() => setCreating(!creating)}
        >
          {creating ? t("putTheFormsIn") : t("newDecorator")}
        </Button>
      </header>
      <section className="admin-card credential-create" hidden={!creating}>
        <Typography.Paragraph>
          {t("declareForCliAndCi", " ")}
          <a
            href="https://github.com/hooxing/hoox/blob/main/docs/reference/cli.md"
            target="_blank"
            rel="noreferrer"
          >
            {t("cliReferences")}
          </a>
          。
        </Typography.Paragraph>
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
            <label className="agent-field" htmlFor={`${formId}-expiry`}>
              {t("duration")}
              <Select
                id={`${formId}-expiry`}
                value={expiryDays}
                onChange={setExpiryDays}
                options={[
                  { value: "7", label: t("days") },
                  { value: "30", label: t("days2") },
                  { value: "60", label: t("days3") },
                  { value: "90", label: t("daysDefault") },
                ]}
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
            </div>
          </fieldset>
          <Button
            className="credential-submit"
            type="primary"
            htmlType="submit"
            loading={busy}
            disabled={!name.trim() || (!read && !write)}
          >
            {t("createDecoration")}
          </Button>
        </form>
      </section>
      {error && <Alert type="error" showIcon title={error} />}
      {oneTimeToken && (
        <Modal
          open
          title={t("pleaseCopyTheTokenImmediately")}
          onCancel={() => setOneTimeToken("")}
          footer={
            <Button type="primary" onClick={() => setOneTimeToken("")}>
              {t("iVeSavedItClose")}
            </Button>
          }
        >
          <p>{t("onlyThisTimeIsShown")}</p>
          <Typography.Paragraph style={{ overflowWrap: "anywhere" }}>
            <code>{oneTimeToken}</code>
          </Typography.Paragraph>
        </Modal>
      )}
      <Card title={t("listOfMedals")}>
        <Space orientation="vertical" style={{ display: "flex", minWidth: 0 }}>
          <Select<AdminAccessTokenStatus>
            aria-label={t("decorationStatusFilter")}
            value={status}
            onChange={selectStatus}
            options={[
              { value: "active", label: t("validity") },
              { value: "expired", label: t("expired") },
              { value: "revoked", label: t("revoked") },
            ]}
          />
          <Table
            loading={loading}
            rowKey="id"
            dataSource={tokens}
            pagination={false}
            scroll={{ x: "max-content" }}
            locale={{ emptyText: t("noMedalsQualified") }}
            columns={[
              { title: t("name"), dataIndex: "name" },
              { title: t("scope"), render: (_, token) => token.scopes.join("、") },
              { title: t("createdBy"), dataIndex: "createdBy" },
              {
                title: t("createdAt"),
                render: (_, token) => <PlatformDate value={token.createdAt} />,
              },
              {
                title: t("lastUse"),
                render: (_, token) => <PlatformDate value={token.lastUsedAt} />,
              },
              {
                title: t("expirationTime"),
                render: (_, token) => <PlatformDate value={token.expiresAt} />,
              },
              {
                title: t("status"),
                render: (_, token) =>
                  token.revokedAt !== null ? (
                    <Tag>{t("revoked")}</Tag>
                  ) : Date.parse(token.expiresAt) <= now ? (
                    <Tag color="warning">{t("expired")}</Tag>
                  ) : (
                    <Tag>{t("validity")}</Tag>
                  ),
              },
              {
                title: t("actions"),
                align: "right",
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
          <nav aria-label={t("decorationPages")}>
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
