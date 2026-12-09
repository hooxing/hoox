import type { CreateApiKeyRequest } from "@hoox/protocol";
import { Alert, Button, Card, Checkbox, Input, Space, Tag } from "antd";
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
  { scope: "runs:create", description: "发起或取消运行（Run）、上传附件与提交反馈" },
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
      {(tenant) => <KeyEditor api={api} tenant={tenant} />}
    </IntegrationTenant>
  );
}

function KeyEditor({ api, tenant }: { readonly api: IntegrationApi; readonly tenant: string }) {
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
      <details className="credential-create">
        <summary className="admin-btn admin-btn-primary">创建 API Key</summary>
        <div className="admin-card">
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
        </div>
      </details>
      <Card
        title="API Key 列表"
        extra={
          <Button disabled={state.busy} onClick={() => void state.refresh()}>
            刷新列表
          </Button>
        }
      >
        <p>
          轮换立即使旧 Key 失效，保留集成身份、作用域与到期时间；吊销同时撤销该身份的空间成员资格。
        </p>
        {!state.items.length && <p>{state.busy ? "正在读取…" : "暂无 API Key。"}</p>}
        <ul className="agent-row-list">
          {state.items.map((key) => (
            <li className="agent-row" key={key.id}>
              <div className="agent-row-identity">
                <strong>{key.name}</strong>
                <code>{key.prefix}…</code>
                <span>{key.note}</span>
                <span>{key.scopes.join("、")}</span>
                <span>
                  创建：{key.createdAt} · 到期：{key.expiresAt ?? "永不过期"} · 最近使用：
                  {key.lastUsedAt ?? "尚未使用"}
                </span>
              </div>
              {key.revokedAt ? (
                <Tag>已吊销：{key.revokedAt}</Tag>
              ) : (
                <details className="credential-row-actions">
                  <summary>更多操作</summary>
                  <Space wrap>
                    <Button
                      disabled={
                        state.busy ||
                        (key.expiresAt !== undefined && Date.parse(key.expiresAt) <= Date.now())
                      }
                      onClick={() =>
                        void state.run(async () => (await api.rotateKey(tenant, key.id)).token)
                      }
                    >
                      轮换
                    </Button>
                    <Button
                      danger
                      disabled={state.busy}
                      onClick={() =>
                        void state.run(async () => {
                          await api.revokeKey(tenant, key.id);
                          return undefined;
                        })
                      }
                    >
                      吊销
                    </Button>
                  </Space>
                </details>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
