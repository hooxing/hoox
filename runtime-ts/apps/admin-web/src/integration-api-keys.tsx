import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { PageAction, PlatformDate } from "./platform-page.js";
import type { ReactNode } from "react";
import type { CreateApiKeyRequest } from "@hoox/protocol";
import { Alert, Button, Dropdown, Checkbox, Input, Tag } from "antd";
import { useCallback, useId, useState } from "react";
import { integrationApi, type IntegrationApi } from "./integration-api.js";
import { IntegrationSecret, IntegrationTenant, useIntegrationItems } from "./integration-shared.js";

const scopeOptions = (
  t: AdminTranslate = zh,
): readonly {
  readonly scope: CreateApiKeyRequest["scopes"][number];
  readonly description: string;
}[] => [
  { scope: "threads:read", description: t("scopeReadAgentsThreads") },
  { scope: "threads:create", description: t("scopeCreateThreads") },
  { scope: "runs:read", description: t("scopeReadRuns") },
  { scope: "runs:create", description: t("scopeStartRuns") },
  { scope: "end-users:represent", description: t("scopeEndUserHeader") },
  { scope: "tool-results:submit", description: t("scopeSubmitToolResults") },
];

export function IntegrationApiKeysPage({
  api = integrationApi,
  navigation,
}: {
  readonly api?: IntegrationApi;
  readonly navigation?: ReactNode;
}) {
  return (
    <IntegrationTenant kind="api-keys" api={api} navigation={navigation}>
      {(tenant, toolbar, creating) => (
        <KeyEditor api={api} tenant={tenant} toolbar={toolbar} creating={creating} />
      )}
    </IntegrationTenant>
  );
}

function KeyEditor({
  api,
  tenant,
  toolbar,
  creating,
}: {
  readonly api: IntegrationApi;
  readonly tenant: string;
  readonly toolbar: ReactNode;
  readonly creating: boolean;
}) {
  const { t } = useAdminCopy();
  const load = useCallback(() => api.listKeys(tenant), [api, tenant]);
  const formId = useId();
  const state = useIntegrationItems(load);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [selected, setSelected] = useState<CreateApiKeyRequest["scopes"]>([
    "threads:read",
    "runs:read",
  ]);
  return (
    <div className="integration-editor">
      {state.error && <Alert type="error" title={state.error} />}
      {state.secret && <IntegrationSecret value={state.secret} dismiss={state.dismissSecret} />}
      <section hidden={!creating} className="admin-card credential-create">
        <form
          className="agent-fields"
          onSubmit={(event) => {
            event.preventDefault();
            void state.run(
              async () =>
                (
                  await api.createKey(tenant, {
                    name,
                    ...(note.trim() ? { note: note.trim() } : {}),
                    scopes: selected,
                    ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
                  })
                ).token,
            );
          }}
        >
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
            <label className="agent-field" htmlFor={`${formId}-note`}>
              {t("note")}
              <Input
                id={`${formId}-note`}
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <label className="agent-field" htmlFor={`${formId}-expires`}>
              {t("expiresAtLabel")}
              <Input
                id={`${formId}-expires`}
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </label>
          </div>
          <fieldset className="credential-scopes">
            <legend>{t("scope")}</legend>
            <div className="credential-scope-grid">
              {scopeOptions(t).map(({ scope, description }) => {
                const checked = selected.includes(scope);
                const descriptionId = `${formId}-scope-${scope}`;
                return (
                  <div
                    key={scope}
                    className={`credential-scope-card${checked ? " is-selected" : ""}`}
                  >
                    <Checkbox
                      checked={checked}
                      aria-describedby={descriptionId}
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked
                            ? [...current, scope]
                            : current.filter((value) => value !== scope),
                        )
                      }
                    >
                      {scope}
                    </Checkbox>
                    <span id={descriptionId} className="credential-scope-desc">
                      {description}
                    </span>
                  </div>
                );
              })}
            </div>
          </fieldset>
          <Button
            type="primary"
            htmlType="submit"
            className="credential-submit"
            disabled={state.busy || !name.trim() || !selected.length}
          >
            {t("createApiKey")}
          </Button>
        </form>
      </section>
      <section className="admin-card credential-list">
        <div className="credential-toolbar">
          {toolbar}
          <PageAction>
            <Button onClick={() => void state.refresh()} disabled={state.busy}>
              {t("refresh")}
            </Button>
          </PageAction>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>{t("name")}</th>
                <th>{t("prefix")}</th>
                <th>{t("permissionScope")}</th>
                <th>{t("lastUsedRecently")}</th>
                <th>{t("validUntil")}</th>
                <th>{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((key) => (
                <tr key={key.id}>
                  <td>
                    <strong>{key.name}</strong>
                    {key.note && <small>{key.note}</small>}
                    <small>
                      {t("createdOnPrefix")}
                      <PlatformDate value={key.createdAt} />
                    </small>
                  </td>
                  <td>
                    <code>{key.prefix}…</code>
                  </td>
                  <td>{key.scopes.join(t === zh ? "、" : ", ")}</td>
                  <td>
                    <PlatformDate value={key.lastUsedAt} empty={t("neverUsed")} />
                  </td>
                  <td>
                    <PlatformDate value={key.expiresAt} empty={t("neverExpires")} />
                  </td>
                  <td>
                    {key.revokedAt ? (
                      <Tag>
                        {t("revokedPrefix")}
                        <PlatformDate value={key.revokedAt} />
                      </Tag>
                    ) : (
                      <Dropdown
                        trigger={["click"]}
                        menu={{
                          items: [
                            {
                              key: "rotate",
                              label: t("rotate"),
                              disabled:
                                state.busy ||
                                (key.expiresAt !== undefined &&
                                  Date.parse(key.expiresAt) <= Date.now()),
                              onClick: () =>
                                void state.run(
                                  async () => (await api.rotateKey(tenant, key.id)).token,
                                ),
                            },
                            {
                              key: "revoke",
                              label: t("revokeKey"),
                              danger: true,
                              disabled: state.busy,
                              onClick: () =>
                                void state.run(async () => {
                                  await api.revokeKey(tenant, key.id);
                                  return undefined;
                                }),
                            },
                          ],
                        }}
                      >
                        <Button size="small" aria-label={key.name + t("moreActionsOf")}>
                          ⋯
                        </Button>
                      </Dropdown>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="credential-list-note">{t("rotateRevokeNote")}</p>
        {!state.items.length && (
          <p role="status">{state.busy ? t("loadingEllipsis2") : t("noApiKeys")}</p>
        )}
      </section>
    </div>
  );
}
