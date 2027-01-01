import { bindHttpToolRequest } from "@hoox/domain/http-tool-spec";
import type {
  AdminHttpDraftDto,
  AdminHttpOverview,
  AdminHttpTrial,
  AdminHttpTrialResult,
} from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Space, Spin, Tag } from "antd";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AdminApiError, isWriteDiscarded } from "./api.js";
import type { HttpToolApi } from "./control-api.js";
import { useToolAction } from "./external-tool-forms.js";
import { HttpToolForm, locations, scalarInput } from "./http-tool-form.js";
import { useAdminCopy } from "./i18n/copy.js";
import { CopyIdButton } from "./identifier.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

const pageClass = "admin-page agent-page-wide workspace-page external-page http-page";
type Batch = AdminHttpOverview["batches"][number];
type TrialArgs = AdminHttpTrial["arguments"];
type HttpPageProps = {
  api: HttpToolApi;
  actorId?: string | undefined;
  navigation?: ReactNode;
};
type DraftProps = HttpPageProps & { draft: AdminHttpDraftDto; refresh: () => Promise<void> };
export function HttpToolsPage({ api, actorId, navigation }: HttpPageProps) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const selected = params.get("draft");
  const [creating, setCreating] = useState<string>();
  const [editing, setEditing] = useState<AdminHttpDraftDto>();
  const [receipt, setReceipt] = useState<string>();
  const query = useQuery({
    queryKey: ["http-tools"],
    queryFn: () => api.listHttpTools(),
    gcTime: 0,
    retry: false,
  });
  const refresh = async () => {
    await query.refetch();
  };
  const show = (draft?: string) => {
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (draft) next.set("draft", draft);
      else next.delete("draft");
      return next;
    });
    setReceipt(undefined);
  };
  if (query.isError)
    return (
      <section className={pageClass}>
        <WorkspacePageHead title={t("httpTools")} />
        {navigation}
        <Alert
          type="error"
          showIcon
          title={t("httpLoad")}
          action={<Button onClick={() => void refresh()}>{t("retry")}</Button>}
        />
      </section>
    );
  if (!query.data)
    return (
      <section className={pageClass}>
        <WorkspacePageHead title={t("httpTools")} />
        {navigation}
        <Spin aria-label={t("loadingExternalTools")} />
      </section>
    );
  const { drafts, batches } = query.data;
  const draft = drafts.find((d) => d.draftId === selected);
  if (creating || editing)
    return (
      <HttpToolForm
        navigation={navigation}
        draft={editing}
        back={() => {
          setCreating(undefined);
          setEditing(undefined);
        }}
        onSave={async (settings) => {
          const saved = await api.saveHttpDraft(
            {
              settings,
              draftId: editing?.draftId ?? String(creating),
              expectedGeneration: editing?.generation ?? 0,
            },
            !!creating,
          );
          await refresh();
          setCreating(undefined);
          setEditing(undefined);
          show(saved.draftId);
        }}
      />
    );
  if (selected && !draft)
    return (
      <Alert
        type="warning"
        title={t("httpMissing")}
        action={<Button onClick={() => show()}>{t("httpBack")}</Button>}
      />
    );
  if (draft)
    return (
      <DraftPanel
        key={`${draft.draftId}:${draft.generation}`}
        actorId={actorId}
        draft={draft}
        api={api}
        refresh={refresh}
        back={() => show()}
        navigation={navigation}
        edit={() => setEditing(draft)}
        batch={batches.find(
          (b) => b.draftId === draft.draftId && b.draftGeneration === draft.generation,
        )}
        published={(id) => {
          show();
          setReceipt(id);
        }}
      />
    );
  const empty = !drafts.length && !batches.length;
  const create = (
    <Button type="primary" onClick={() => setCreating(`http_${crypto.randomUUID()}`)}>
      {t("httpNew")}
    </Button>
  );
  const latest = batches.find((b) => b.batchId === receipt && !b.revoked);
  return (
    <section className={pageClass}>
      <WorkspacePageHead title={t("httpTools")} actions={!empty && create} />
      {navigation}
      {latest && (
        <Alert
          type="success"
          showIcon
          title={t("httpPublished", latest.displayName)}
          action={<Button onClick={() => navigate("/agent-definitions")}>{t("httpAgent")}</Button>}
        />
      )}
      {empty ? (
        <Card title={t("httpEmpty")}>{create}</Card>
      ) : (
        <>
          <Card title={t("httpDrafts")}>
            {drafts.length ? (
              <ul className="agent-row-list">
                {drafts.map((d) => (
                  <li className="agent-row" key={d.draftId}>
                    <div className="agent-row-identity">
                      <strong>{d.displayName}</strong>
                      <small>
                        {d.httpSpec.method} · {d.endpoint}
                        {d.httpSpec.pathTemplate}
                      </small>
                    </div>
                    <SecretStatus
                      configured={d.credentialConfigured}
                      noAuth={d.httpSpec.auth.kind === "none"}
                    />
                    <Button size="small" onClick={() => show(d.draftId)}>
                      {t("manageDraft")}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              t("httpNoDrafts")
            )}
          </Card>
          <Card title={t("httpVersions")}>
            {batches.length
              ? batches.map((batch) => (
                  <Version
                    key={batch.batchId}
                    batch={batch}
                    api={api}
                    refresh={refresh}
                    open={batch.batchId === receipt}
                  />
                ))
              : t("httpNoVersions")}
          </Card>
        </>
      )}
    </section>
  );
}
function SecretStatus({ configured, noAuth = false }: { configured: boolean; noAuth?: boolean }) {
  const { t } = useAdminCopy();
  return (
    <Tag className={configured || noAuth ? "http-ok" : ""}>
      {t(noAuth ? "httpNoAuth" : configured ? "httpConfigured" : "httpPending")}
    </Tag>
  );
}
function VersionId({ id }: { id: string }) {
  const { t } = useAdminCopy();
  return (
    <span>
      <code>{id}</code> <CopyIdButton value={id} label={t("copyId")} />
    </span>
  );
}
function DraftPanel({
  draft,
  api,
  actorId,
  refresh,
  back,
  navigation,
  edit,
  published,
  batch,
}: DraftProps & {
  back: () => void;
  edit: () => void;
  published: (id: string) => void;
  batch: Batch | undefined;
}) {
  const { t } = useAdminCopy();
  const action = useToolAction();
  const fieldId = useId();
  const [secret, setSecret] = useState<"write" | "clear">();
  const [confirm, setConfirm] = useState<TrialArgs>();
  const [result, setResult] = useState<AdminHttpTrialResult>();
  const [sending, setSending] = useState(false);
  const [addressError, setAddressError] = useState(false);
  const spec = draft.httpSpec;
  const noAuth = spec.auth.kind === "none";
  const ready = noAuth || draft.credentialConfigured;
  const generation = { expectedGeneration: draft.generation };
  const disabled = action.pending || !!secret;
  const write = draft.sideEffect === "write";
  const changeSecret = (credential: string | null) =>
    void action.run(async () => {
      try {
        await api.setHttpCredential(draft.draftId, { ...generation, credential });
      } catch (error) {
        if (isWriteDiscarded(error)) return;
        action.setError(
          t(
            error instanceof AdminApiError && error.status === 409
              ? "httpConflict"
              : "httpSecretFailed",
          ),
        );
        return;
      }
      setSecret(undefined);
      setConfirm(undefined);
      setResult(undefined);
      await refresh();
    });
  function send(args: TrialArgs) {
    void action.run(async () => {
      setSending(true);
      setConfirm(undefined);
      setResult(undefined);
      try {
        setResult(
          await api.tryHttpDraft(
            draft.draftId,
            {
              ...generation,
              arguments: args,
              ...(write ? { confirmWrite: true as const } : {}),
            },
            actorId,
          ),
        );
      } catch (error) {
        if (isWriteDiscarded(error)) return;
        if (error instanceof AdminApiError && error.status === 409)
          action.setError(t("httpConflict"));
        else if (error instanceof AdminApiError && error.status === 400)
          action.setError(t("httpBadParam"));
        else setResult({ status: "unknown", durationMs: 0 });
      } finally {
        setSending(false);
      }
    });
  }
  function tryOnce(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !ready) return;
    const data = new FormData(event.currentTarget);
    const args: TrialArgs = Object.create(null);
    for (const p of spec.parameters) {
      if (p.source !== "model") continue;
      const text = String(data.get(p.name) ?? "");
      if (!p.required && !text) continue;
      let value: unknown;
      if (p.type === "object" || p.type === "array") {
        try {
          value = JSON.parse(text);
        } catch {
          action.setError(t("httpBadValue", p.name));
          return;
        }
      } else value = scalarInput(p.type, text);
      if (value === undefined || text === "") {
        action.setError(t("httpBadValue", p.name));
        return;
      }
      args[p.name] = value;
    }
    try {
      bindHttpToolRequest(draft.endpoint, spec, args);
    } catch {
      action.setError(t("httpBadParam"));
      return;
    }
    action.setError("");
    setResult(undefined);
    if (write) setConfirm(args);
    else send(args);
  }
  const openSecret = (mode: "write" | "clear") => {
    setConfirm(undefined);
    setResult(undefined);
    setSecret(mode);
  };
  const canPublish = ready && !disabled && !confirm;
  const confirmedRequest = confirm ? bindHttpToolRequest(draft.endpoint, spec, confirm) : undefined;
  const path = draft.endpoint + spec.pathTemplate;
  return (
    <section className={pageClass}>
      <WorkspacePageHead
        title={draft.displayName}
        description={`http__${draft.serverName}`}
        parent={{ label: t("httpTools"), onBack: back, disabled: action.pending }}
        actions={
          batch ? (
            <Button disabled={action.pending} onClick={() => published(batch.batchId)}>
              {t("httpView")}
            </Button>
          ) : (
            <Button
              type="primary"
              disabled={!canPublish}
              onClick={() =>
                void action.run(async () => {
                  setAddressError(false);
                  const version = await api
                    .publishHttpDraft(draft.draftId, generation)
                    .catch((error: unknown) => {
                      if (
                        error instanceof AdminApiError &&
                        error.fields?.some(
                          (field) =>
                            field?.path === "/settings/endpoint" &&
                            field.code === "PUBLISH_REJECTED",
                        )
                      ) {
                        setAddressError(true);
                        return;
                      }
                      throw error;
                    });
                  if (!version) return;
                  await refresh();
                  published(version.batchId);
                })
              }
            >
              {t("httpPublish")}
            </Button>
          )
        }
      />
      {navigation}
      <Card
        title={t("httpSettings")}
        extra={
          <Button disabled={disabled} size="small" onClick={edit}>
            {t("editSettings")}
          </Button>
        }
      >
        <dl className="http-summary">
          <dt>{t("httpAddress")}</dt>
          <dd>
            <code>
              {spec.method} {path}
            </code>
            {addressError && <Alert type="error" title={t("httpAddressRejected")} />}
          </dd>
          <dt>{t("httpAction")}</dt>
          <dd>
            <Tag color={write ? "warning" : "default"}>{t(write ? "writesData" : "readOnly")}</Tag>
          </dd>
          <dt>{t("httpDescription")}</dt>
          <dd>{spec.description}</dd>
          {spec.parameters.length > 0 && (
            <>
              <dt>{t("httpParams")}</dt>
              <dd>
                {spec.parameters.map((p) => (
                  <div key={p.name}>
                    <code>{p.name}</code> · {t(locations[p.location])} ·{" "}
                    {p.source === "fixed" ? `${t("httpFixed")} ${String(p.value)}` : t("httpModel")}
                  </div>
                ))}
              </dd>
            </>
          )}
          <dt>{t("httpAuth")}</dt>
          <dd>
            {spec.auth.kind === "none"
              ? t("httpNoAuth")
              : spec.auth.kind === "header"
                ? spec.auth.name
                : spec.auth.kind === "hmac_v1"
                  ? "Hoox HMAC v1"
                  : "Bearer"}
          </dd>
          {spec.resultPaths.length > 0 && (
            <>
              <dt>{t("httpPaths")}</dt>
              <dd>{spec.resultPaths.join(", ")}</dd>
            </>
          )}
          {(draft.timeoutMs !== 10000 || draft.maxResponseBytes !== 65536) && (
            <>
              <dt>{t("advancedSettings")}</dt>
              <dd>{t("timeoutAndLimit", draft.timeoutMs, draft.maxResponseBytes)}</dd>
            </>
          )}
        </dl>
        {(!noAuth || batch?.revoked) && (
          <div className="http-secret tool-form-fields">
            {!noAuth && (
              <>
                <Space wrap>
                  <SecretStatus configured={draft.credentialConfigured} />
                  {!secret && (
                    <>
                      <Button
                        size="small"
                        disabled={action.pending}
                        onClick={() => openSecret("write")}
                      >
                        {t(draft.credentialConfigured ? "httpReplace" : "httpSet")}
                      </Button>
                      {draft.credentialConfigured && (
                        <Button
                          size="small"
                          disabled={action.pending}
                          onClick={() => openSecret("clear")}
                        >
                          {t("httpClear")}
                        </Button>
                      )}
                    </>
                  )}
                </Space>
                {secret === "write" && (
                  <form
                    className="tool-form-fields"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const input = e.currentTarget.elements.namedItem(
                        "credential",
                      ) as HTMLInputElement;
                      const value = input.value;
                      input.value = "";
                      changeSecret(value);
                    }}
                  >
                    <label className="agent-field" htmlFor={fieldId}>
                      <span>{t("httpSecret")}</span>
                      <input
                        id={fieldId}
                        name="credential"
                        className="tool-credential"
                        type="password"
                        autoComplete="new-password"
                        required
                        disabled={action.pending}
                      />
                      {spec.auth.kind !== "hmac_v1" && (
                        <small>
                          {t(spec.auth.kind === "header" ? "httpHeaderHint" : "httpBearerHint")}
                        </small>
                      )}
                    </label>
                    <Space>
                      <Button type="primary" htmlType="submit" loading={action.pending}>
                        {t("httpSaveSecret")}
                      </Button>
                      <Button disabled={action.pending} onClick={() => setSecret(undefined)}>
                        {t("cancel")}
                      </Button>
                    </Space>
                  </form>
                )}
                {secret === "clear" && (
                  <Alert
                    type="warning"
                    title={t("httpClearHint")}
                    action={
                      <Space>
                        <Button danger disabled={action.pending} onClick={() => changeSecret(null)}>
                          {t("confirmClear")}
                        </Button>
                        <Button disabled={action.pending} onClick={() => setSecret(undefined)}>
                          {t("cancel")}
                        </Button>
                      </Space>
                    }
                  />
                )}
                {draft.credentialConfigured && spec.auth.kind === "hmac_v1" && (
                  <div>
                    <strong>{t("httpSigningId")}</strong>{" "}
                    <VersionId id={draft.candidateVersionId} />
                    <div>
                      <small>{t("httpSigningHint")}</small>
                    </div>
                  </div>
                )}
              </>
            )}
            {batch?.revoked && <Alert type="warning" title={t("httpPublishedRevoked")} />}
          </div>
        )}
      </Card>
      {action.error && (
        <Alert
          type="error"
          title={action.error}
          action={<Button onClick={() => void refresh()}>{t("refreshDraft")}</Button>}
        />
      )}
      <Card title={t("httpTry")}>
        {ready ? (
          <form
            onSubmit={tryOnce}
            onChange={() => {
              setConfirm(undefined);
              setResult(undefined);
            }}
          >
            <fieldset className="tool-form-fields" disabled={disabled}>
              {spec.parameters.map((p) =>
                p.source === "fixed" ? null : (
                  <label className="agent-field" key={p.name} htmlFor={`${fieldId}-${p.name}`}>
                    <span>
                      <code>{p.name}</code>
                      {p.description && ` · ${p.description}`} ·{" "}
                      {t(p.required ? "httpRequired" : "httpOptional")}
                    </span>
                    {p.type === "boolean" ? (
                      <select
                        id={`${fieldId}-${p.name}`}
                        required={p.required}
                        name={p.name}
                        defaultValue=""
                      >
                        <option value="">—</option>
                        <option value="true">{t("httpTrue")}</option>
                        <option value="false">{t("httpFalse")}</option>
                      </select>
                    ) : p.type === "object" || p.type === "array" ? (
                      <>
                        <Input.TextArea
                          id={`${fieldId}-${p.name}`}
                          name={p.name}
                          required={p.required}
                          rows={3}
                          placeholder={p.type === "object" ? "{}" : "[]"}
                        />
                        <small>{t("httpTrialJson")}</small>
                      </>
                    ) : (
                      <Input
                        id={`${fieldId}-${p.name}`}
                        name={p.name}
                        required={p.required}
                        autoComplete="off"
                      />
                    )}
                  </label>
                ),
              )}
              <Space>
                <Button disabled={disabled || !!confirm} loading={sending} htmlType="submit">
                  {t(sending ? "httpSending" : "httpTry")}
                </Button>
                <small>{t("httpRequestHint", new URL(draft.endpoint).host)}</small>
              </Space>
              {confirm && confirmedRequest && (
                <Alert
                  type="warning"
                  showIcon
                  title={t("httpConfirm")}
                  description={
                    <div className="tool-form-fields">
                      <span>{t("httpConfirmHint")}</span>
                      <code>
                        {spec.method} {draft.endpoint}
                        {confirmedRequest.path}
                      </code>
                      {confirmedRequest.body && <pre>{confirmedRequest.body}</pre>}
                      <Space>
                        <Button type="primary" disabled={disabled} onClick={() => send(confirm)}>
                          {t("httpSend")}
                        </Button>
                        <Button onClick={() => setConfirm(undefined)}>{t("cancel")}</Button>
                      </Space>
                    </div>
                  }
                />
              )}
            </fieldset>
          </form>
        ) : (
          <small>{t("httpNeedSecret")}</small>
        )}
        {result && <TrialResult result={result} />}
      </Card>
    </section>
  );
}
const failureCopy = {
  EXTERNAL_TOOL_UNAVAILABLE: "httpUnavailable",
  EXTERNAL_TOOL_TIMEOUT: "httpTimeout",
  EXTERNAL_TOOL_REJECTED: "httpRejected",
  EXTERNAL_TOOL_SERVER_ERROR: "httpServerError",
  EXTERNAL_TOOL_RESPONSE_LIMIT: "httpResponseLimit",
  EXTERNAL_TOOL_INVALID_ARGUMENTS: "httpInvalidArgs",
  EXTERNAL_TOOL_RESULT_UNKNOWN: "httpUnknown",
} as const;
const statusCopy = {
  withheld: "httpWithheld",
  unknown: "httpUnknown",
  blocked: "httpUnavailable",
  unavailable: "httpUnavailable",
  rejected: "httpRejected",
} as const;
function TrialResult({ result }: { result: AdminHttpTrialResult }) {
  const { t } = useAdminCopy();
  if (result.status === "success") {
    return (
      <div role="status" className="http-result">
        <strong>{t("httpSuccess", result.durationMs)}</strong>
        {result.replayed ? (
          <div>{t("httpReplay")}</div>
        ) : (
          <>
            <div>{t("httpOutput")}</div>
            <pre>{result.content}</pre>
            <small>{t("httpWarning")}</small>
          </>
        )}
      </div>
    );
  }
  if (result.content && !result.replayed) {
    return (
      <div role="status" className="http-result">
        <pre>{result.content}</pre>
      </div>
    );
  }
  const title =
    result.failure?.httpStatus !== undefined
      ? `HTTP ${result.failure.httpStatus}`
      : t(result.failure ? failureCopy[result.failure.code] : statusCopy[result.status]);
  return (
    <div role="status" className="http-result">
      <Alert showIcon type="warning" title={title} />
      {result.replayed && <div>{t("httpReplay")}</div>}
    </div>
  );
}
function Version({
  api,
  batch,
  refresh,
  open,
}: {
  api: HttpToolApi;
  batch: Batch;
  refresh: () => Promise<void>;
  open: boolean;
}) {
  const { t } = useAdminCopy();
  const action = useToolAction();
  const [revoking, setRevoking] = useState(false);
  const fieldId = useId();
  const address = [batch.method, `${batch.endpoint}${batch.pathTemplate ?? ""}`]
    .filter(Boolean)
    .join(" ");
  return (
    <details className="tool-batch" open={open}>
      <summary>
        <span className="http-batch-head">
          <strong>{batch.displayName}</strong>
          <span className="http-batch-tags">
            <Tag>{t(batch.tools[0]?.sideEffect === "read_only" ? "readOnly" : "writesData")}</Tag>
            {batch.revoked && <Tag>{t("revoked")}</Tag>}
          </span>
        </span>
      </summary>
      <dl className="http-summary">
        <dt>{t("httpAddress")}</dt>
        <dd>
          <code>{address}</code>
        </dd>
        {batch.resultPaths?.length ? (
          <>
            <dt>{t("httpPaths")}</dt>
            <dd>{batch.resultPaths.join(", ")}</dd>
          </>
        ) : null}
      </dl>
      {batch.tools.map((tool) => (
        <dl className="http-summary" key={tool.toolVersionId}>
          <dt>{t("httpSlug")}</dt>
          <dd>
            <code>{tool.modelToolName}</code>
          </dd>
          <dt>{t("httpDescription")}</dt>
          <dd>{tool.description}</dd>
          <dt>{t("httpVersion")}</dt>
          <dd>
            <VersionId id={tool.toolVersionId} />
          </dd>
        </dl>
      ))}
      {batch.revoked ? (
        <p>
          {t("revokeReasonColon")}
          {batch.revocationReason}
        </p>
      ) : revoking ? (
        <form
          className="tool-form-fields"
          onSubmit={(e) => {
            e.preventDefault();
            const reason = String(new FormData(e.currentTarget).get("reason") ?? "").trim();
            if (!reason || new TextEncoder().encode(reason).length > 500) {
              action.setError(t("httpReason"));
              return;
            }
            void action.run(async () => {
              await api.revokeToolBatch(batch.batchId, { reason });
              await refresh();
              setRevoking(false);
            });
          }}
        >
          <Alert
            type="warning"
            title={t("confirmRevokeVersion", batch.displayName)}
            description={t("httpRevokeHint")}
          />
          <label className="agent-field" htmlFor={fieldId}>
            <span>{t("revokeReasonLabel")}</span>
            <Input id={fieldId} name="reason" maxLength={500} required />
            <small>{t("httpReason")}</small>
          </label>
          <Space>
            <Button htmlType="submit" danger type="primary" loading={action.pending}>
              {t("confirmRevoke")}
            </Button>
            <Button disabled={action.pending} onClick={() => setRevoking(false)}>
              {t("cancel")}
            </Button>
          </Space>
        </form>
      ) : (
        <Button size="small" danger onClick={() => setRevoking(true)}>
          {t("httpRevoke")}
        </Button>
      )}
      {action.error && <Alert type="error" title={action.error} />}
    </details>
  );
}
