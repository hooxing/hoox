import { PageAction, PlatformDate } from "./platform-page.js";
import type { ReactNode } from "react";
import type { CreateApiKeyRequest } from "@hoox/protocol";
import { Alert, Button, Dropdown, Checkbox, Input, Tag } from "antd";
import { useCallback, useId, useState } from "react";
import { integrationApi, type IntegrationApi } from "./integration-api.js";
import { IntegrationSecret, IntegrationTenant, useIntegrationItems } from "./integration-shared.js";

const scopeOptions: readonly {
  readonly scope: CreateApiKeyRequest["scopes"][number];
  readonly description: string;
}[] = [
  { scope: "threads:read", description: "查看已发布 Agent 列表与对话（Thread）" },
  { scope: "threads:create", description: "创建新对话（Thread）" },
  { scope: "runs:read", description: "读取运行状态、流式事件与交付物（Artifact）" },
  { scope: "runs:create", description: "发起或取消运行、上传附件与提交反馈" },
  { scope: "end-users:represent", description: "允许通过 Hoox-End-User 代表终端用户调用" },
  { scope: "tool-results:submit", description: "提交客户端工具调用结果（requires_action）" },
];

export function IntegrationApiKeysPage({
  api = integrationApi,
}: {
  readonly api?: IntegrationApi;
}) {
  return (
    <IntegrationTenant title="API Key" api={api}>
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
              名称
              <Input
                id={`${formId}-name`}
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="agent-field" htmlFor={`${formId}-note`}>
              备注
              <Input
                id={`${formId}-note`}
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <label className="agent-field" htmlFor={`${formId}-expires`}>
              到期时间
              <Input
                id={`${formId}-expires`}
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </label>
          </div>
          <fieldset className="credential-scopes">
            <legend>作用域</legend>
            <div className="credential-scope-grid">
              {scopeOptions.map(({ scope, description }) => {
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
            创建 API Key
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
                <th>前缀</th>
                <th>权限范围</th>
                <th>最近使用</th>
                <th>有效期至</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((key) => (
                <tr key={key.id}>
                  <td>
                    <strong>{key.name}</strong>
                    {key.note && <small>{key.note}</small>}
                    <small>
                      创建于 <PlatformDate value={key.createdAt} />
                    </small>
                  </td>
                  <td>
                    <code>{key.prefix}…</code>
                  </td>
                  <td>{key.scopes.join("、")}</td>
                  <td>
                    <PlatformDate value={key.lastUsedAt} empty="尚未使用" />
                  </td>
                  <td>
                    <PlatformDate value={key.expiresAt} empty="永不过期" />
                  </td>
                  <td>
                    {key.revokedAt ? (
                      <Tag>
                        已吊销 · <PlatformDate value={key.revokedAt} />
                      </Tag>
                    ) : (
                      <Dropdown
                        trigger={["click"]}
                        menu={{
                          items: [
                            {
                              key: "rotate",
                              label: "轮换",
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
                              label: "吊销",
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
                        <Button size="small" aria-label={key.name + "的更多操作"}>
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
        <p className="credential-list-note">
          轮换后旧密钥立即失效；吊销会同时撤销该身份的空间成员资格。
        </p>
        {!state.items.length && <p role="status">{state.busy ? "正在读取…" : "暂无 API Key。"}</p>}
      </section>
    </div>
  );
}
