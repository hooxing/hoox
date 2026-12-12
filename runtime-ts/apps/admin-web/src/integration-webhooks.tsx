import { useAdminCopy, zh } from "./i18n/copy.js";
import { PageAction, PlatformDate } from "./platform-page.js";
import type { ReactNode } from "react";
import type { WebhookEventType } from "@hoox/protocol";
import { Alert, Button, Dropdown, Input } from "antd";
import { useCallback, useId, useState } from "react";
import { integrationApi, type IntegrationApi } from "./integration-api.js";
import { IntegrationSecret, IntegrationTenant, useIntegrationItems } from "./integration-shared.js";

const events: readonly WebhookEventType[] = [
  "run.waiting",
  "run.requires_action",
  "run.succeeded",
  "run.failed",
  "run.cancelled",
  "artifact.published",
];

export function IntegrationWebhooksPage({
  api = integrationApi,
  navigation,
}: {
  readonly api?: IntegrationApi;
  readonly navigation?: ReactNode;
}) {
  return (
    <IntegrationTenant kind="webhooks" api={api} navigation={navigation}>
      {(tenant, toolbar, creating) => (
        <WebhookEditor api={api} tenant={tenant} toolbar={toolbar} creating={creating} />
      )}
    </IntegrationTenant>
  );
}

function WebhookEditor({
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
  const load = useCallback(() => api.listWebhooks(tenant), [api, tenant]);
  const formId = useId();
  const state = useIntegrationItems(load);
  const [name, setName] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [selected, setSelected] = useState<WebhookEventType[]>(["run.succeeded", "run.failed"]);
  return (
    <div className="integration-editor">
      {state.error && <Alert type="error" title={state.error} />}
      {state.secret && <IntegrationSecret value={state.secret} dismiss={state.dismissSecret} />}
      <section hidden={!creating} className="admin-card credential-create">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void state.run(
              async () =>
                (await api.createWebhook(tenant, { name, endpointUrl, eventTypes: selected }))
                  .secret,
            );
          }}
        >
          <div className="credential-form-fields">
            <label htmlFor={`${formId}-name`}>
              {t("name")}
              <Input
                id={`${formId}-name`}
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label htmlFor={`${formId}-endpoint`}>
              {t("publicHttpsUrl")}
              <Input
                id={`${formId}-endpoint`}
                type="url"
                required
                maxLength={2048}
                value={endpointUrl}
                onChange={(event) => setEndpointUrl(event.target.value)}
              />
            </label>
          </div>
          <fieldset className="credential-scopes">
            <legend>{t("eventSubscriptions")}</legend>
            <div className="credential-scope-options">
              {events.map((type) => (
                <label key={type}>
                  <input
                    type="checkbox"
                    checked={selected.includes(type)}
                    onChange={(event) =>
                      setSelected((current) =>
                        event.target.checked
                          ? [...current, type]
                          : current.filter((value) => value !== type),
                      )
                    }
                  />
                  {type}
                </label>
              ))}
            </div>
          </fieldset>
          <Button
            type="primary"
            htmlType="submit"
            disabled={state.busy || !name.trim() || !endpointUrl || !selected.length}
          >
            {t("registerWebhook")}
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
                <th>{t("receiverUrl")}</th>
                <th>{t("subscribedEvents")}</th>
                <th>{t("createdDate")}</th>
                <th>{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((webhook) => (
                <tr key={webhook.id}>
                  <td>
                    <strong>{webhook.name}</strong>
                    {webhook.disabledAt && (
                      <small>
                        {t("disabledPrefix")}
                        <PlatformDate value={webhook.disabledAt} />
                      </small>
                    )}
                    {webhook.disabledReason && <small>{webhook.disabledReason}</small>}
                  </td>
                  <td>{webhook.endpointUrl}</td>
                  <td>{webhook.eventTypes.join(t === zh ? "、" : ", ")}</td>
                  <td>
                    <PlatformDate value={webhook.createdAt} />
                  </td>
                  <td>
                    <Dropdown
                      trigger={["click"]}
                      menu={{
                        items: [
                          {
                            key: "rotate",
                            label: t("rotateSecret"),
                            disabled: state.busy,
                            onClick: () =>
                              void state.run(
                                async () => (await api.rotateWebhook(tenant, webhook.id)).secret,
                              ),
                          },
                          ...(!webhook.disabledAt
                            ? [
                                {
                                  key: "disable",
                                  label: t("disable"),
                                  danger: true,
                                  disabled: state.busy,
                                  onClick: () =>
                                    void state.run(async () => {
                                      await api.disableWebhook(tenant, webhook.id);
                                      return undefined;
                                    }),
                                },
                              ]
                            : []),
                          {
                            key: "remove",
                            label: t("delete"),
                            danger: true,
                            disabled: state.busy,
                            onClick: () =>
                              void state.run(async () => {
                                await api.removeWebhook(tenant, webhook.id);
                                return undefined;
                              }),
                          },
                        ],
                      }}
                    >
                      <Button size="small" aria-label={webhook.name + t("moreActionsOf")}>
                        ⋯
                      </Button>
                    </Dropdown>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="credential-list-note">{t("webhookDisabledNote")}</p>
        {!state.items.length && (
          <p role="status">{state.busy ? t("loadingEllipsis2") : t("noWebhooks")}</p>
        )}
      </section>
    </div>
  );
}
