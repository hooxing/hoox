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
}: {
  readonly api?: IntegrationApi;
}) {
  return (
    <IntegrationTenant title="Webhook" api={api}>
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
              名称
              <Input
                id={`${formId}-name`}
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label htmlFor={`${formId}-endpoint`}>
              公网 HTTPS 地址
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
            <legend>事件订阅</legend>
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
            注册 Webhook
          </Button>
        </form>
      </section>
      <section className="admin-card credential-list">
        <div className="credential-toolbar">
          {toolbar}
          <PageAction>
            <Button onClick={() => void state.refresh()} disabled={state.busy}>
              刷新
            </Button>
          </PageAction>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>接收地址</th>
                <th>订阅事件</th>
                <th>创建日期</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((webhook) => (
                <tr key={webhook.id}>
                  <td>
                    <strong>{webhook.name}</strong>
                    {webhook.disabledAt && (
                      <small>
                        已停用 · <PlatformDate value={webhook.disabledAt} />
                      </small>
                    )}
                    {webhook.disabledReason && <small>{webhook.disabledReason}</small>}
                  </td>
                  <td>{webhook.endpointUrl}</td>
                  <td>{webhook.eventTypes.join("、")}</td>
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
                            label: "轮换密钥",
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
                                  label: "停用",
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
                            label: "删除",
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
                      <Button size="small" aria-label={webhook.name + "的更多操作"}>
                        ⋯
                      </Button>
                    </Dropdown>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="credential-list-note">
          停用后需删除并重新注册；签名密钥仅在注册或轮换时显示。
        </p>
        {!state.items.length && <p role="status">{state.busy ? "正在读取…" : "暂无 Webhook。"}</p>}
      </section>
    </div>
  );
}
