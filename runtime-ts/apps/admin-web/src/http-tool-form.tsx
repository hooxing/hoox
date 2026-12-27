import { httpToolModelSchema, parseHttpToolAddress } from "@hoox/domain/http-tool-spec";
import type { AdminHttpDraftDto, AdminHttpDraftSettings } from "@hoox/protocol";
import { Alert, Button, Card, Input, Tag } from "antd";
import { type FormEvent, useId, useState } from "react";
import { useToolAction } from "./external-tool-forms.js";
import { useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

type Spec = AdminHttpDraftSettings["httpSpec"];
type Param = Spec["parameters"][number];
interface Row {
  key: string;
  name: string;
  location: Param["location"];
  type: Param["type"];
  source: Param["source"];
  required: boolean;
  description: string;
  value: string;
  fixedQuery: boolean;
}
const types = {
  string: "httpText",
  integer: "httpInteger",
  number: "httpNumber",
  boolean: "httpBoolean",
} as const;
export const locations = { path: "httpPath", query: "httpQuery", body: "httpBody" } as const;
function makeRow(p: Param): Row {
  return {
    ...p,
    key: crypto.randomUUID(),
    required: p.source === "model" ? p.required : true,
    description: p.source === "model" ? (p.description ?? "") : "",
    value: p.source === "fixed" ? String(p.value) : "",
    fixedQuery: p.location === "query" && p.source === "fixed",
  };
}
function parseUrl(raw: string) {
  try {
    return parseHttpToolAddress(raw);
  } catch {
    return undefined;
  }
}
function slugFor(path: string) {
  return (
    path
      .split("/")
      .reverse()
      .find((s) => /^[a-z][a-z\d_]{0,57}$/iu.test(s)) ?? ""
  );
}
export function scalarInput(type: Param["type"], text: string) {
  if (type === "string") return text;
  if (type === "boolean") return text === "true";
  if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/u.test(text)) return undefined;
  const value = Number(text);
  return (type === "integer" ? Number.isSafeInteger(value) : Number.isFinite(value))
    ? value
    : undefined;
}
const byteLength = (value: string) => new TextEncoder().encode(value).length;
export function HttpToolForm({
  draft,
  onSave,
  back,
}: {
  draft: AdminHttpDraftDto | undefined;
  onSave: (settings: AdminHttpDraftSettings) => Promise<void>;
  back: () => void;
}) {
  const { t } = useAdminCopy();
  const formId = useId();
  const action = useToolAction();
  const spec = draft?.httpSpec;
  const locked = !!draft?.credentialConfigured;
  const [method, setMethod] = useState<Spec["method"]>(spec?.method ?? "GET");
  const [auth, setAuth] = useState<Spec["auth"]["kind"]>(spec?.auth.kind ?? "bearer");
  const [url, setUrl] = useState(draft ? draft.endpoint + draft.httpSpec.pathTemplate : "");
  const [lastUrl, setLastUrl] = useState(url);
  const [rows, setRows] = useState(() => spec?.parameters.map(makeRow) ?? []);
  const [slug, setSlug] = useState(draft?.serverName);
  const [problem, setProblem] = useState<{ field: string; message: string }>();
  const address = parseUrl(url);
  const identifier = slug ?? slugFor(address?.pathTemplate ?? "");
  const [readOnly, setReadOnly] = useState(
    spec?.method === "POST" && draft?.sideEffect === "read_only",
  );
  const update = (key: string, patch: Partial<Row>) =>
    setRows((old) => old.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const location = (row: Row) =>
    row.location === "path"
      ? "path"
      : method === "GET" || (row.fixedQuery && row.source === "fixed")
        ? "query"
        : "body";
  function syncUrl(value: string) {
    const parsed = parseUrl(value);
    if (!parsed) return rows;
    const removed = rows.filter(
      (row) => row.location === "path" && !parsed.pathNames.has(row.name),
    );
    if (removed.length && !window.confirm(t("httpDrop", removed.map((r) => r.name).join(", ")))) {
      setUrl(lastUrl);
      return undefined;
    }
    const result = [...parsed.pathNames].map(
      (name) =>
        rows.find((row) => row.location === "path" && row.name === name) ??
        makeRow({ name, location: "path", source: "model", type: "string", required: true }),
    );
    result.push(...rows.filter((row) => row.location !== "path"));
    for (const [name, value] of parsed.query)
      result.push(makeRow({ name, location: "query", source: "fixed", type: "string", value }));
    setLastUrl(parsed.endpoint + parsed.pathTemplate);
    setUrl(parsed.endpoint + parsed.pathTemplate);
    setRows(result);
    return result;
  }
  const describe = (field: string) =>
    problem?.field === field
      ? { "aria-invalid": true as const, "aria-describedby": `${formId}-error` }
      : {};
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    function fail(field: string, message: string) {
      const control = form.elements.namedItem(field);
      if (control instanceof HTMLElement) {
        const advanced = control.closest("details");
        if (advanced) advanced.open = true;
        control.focus();
      }
      setProblem({ field, message });
      action.setError("");
    }
    const displayName = text("displayName"),
      description = text("description");
    if (!displayName || byteLength(displayName) > 200)
      return fail("displayName", t("httpBadSize", 200));
    if (!address) {
      try {
        parseHttpToolAddress(url);
      } catch (e) {
        return fail(
          "url",
          e instanceof Error && e.message !== "HTTP_TOOL_SPEC_INVALID"
            ? t("httpFixedHelp")
            : t("httpBadUrl"),
        );
      }
      return;
    }
    const current = syncUrl(url);
    if (!current) return;
    if (!description || byteLength(description) > 2048)
      return fail("description", t("httpBadSize", 2048));
    const parameters: Param[] = [];
    for (const row of current) {
      const name = row.name.trim();
      if (parameters.some((p) => p.name === name)) return fail(row.key, t("httpDuplicate"));
      if (!/^[a-zA-Z0-9._~-]{1,64}$/u.test(name) || byteLength(row.description) > 2048)
        return fail(row.key, t("httpBadParam"));
      const common = { name, type: row.type, location: location(row) } as const;
      if (row.source === "model")
        parameters.push({
          ...common,
          source: "model",
          required: row.required,
          ...(row.description.trim() ? { description: row.description.trim() } : {}),
        });
      else {
        const value = scalarInput(row.type, row.value);
        if (value === undefined || row.value === "")
          return fail(`${row.key}-value`, t("httpBadValue", name));
        parameters.push({ ...common, source: "fixed", value });
      }
    }
    const httpSpec: Spec = {
      format: 1,
      description,
      method,
      pathTemplate: address.pathTemplate,
      parameters,
      auth: { kind: "bearer" },
      resultPaths: [],
    };
    try {
      httpToolModelSchema(address.endpoint, httpSpec);
    } catch (e) {
      return fail(
        "url",
        e instanceof Error && e.message !== "HTTP_TOOL_SPEC_INVALID"
          ? t("httpFixedHelp")
          : t("httpBadParam"),
      );
    }
    httpSpec.auth = auth === "header" ? { kind: auth, name: text("header") } : { kind: auth };
    try {
      httpToolModelSchema(address.endpoint, httpSpec);
    } catch {
      return fail("header", t("httpBadHeader"));
    }
    for (const [index, line] of text("paths").split("\n").entries()) {
      if (!line.trim()) continue;
      httpSpec.resultPaths.push(line.trim());
      try {
        httpToolModelSchema(address.endpoint, httpSpec);
      } catch {
        return fail("paths", t("httpBadPath", index + 1));
      }
    }
    if (!/^[a-z][a-z\d_]{0,57}$/iu.test(identifier)) return fail("slug", t("httpBadSlug"));
    setProblem(undefined);
    void action.run(() =>
      onSave({
        displayName,
        serverName: identifier,
        endpoint: address.endpoint,
        timeoutMs: Number(text("timeout")),
        maxResponseBytes: Number(text("limit")),
        sideEffect: method === "GET" || (method === "POST" && readOnly) ? "read_only" : "write",
        httpSpec,
      }),
    );
  }
  return (
    <section className="admin-page agent-page-wide workspace-page external-page external-form-page http-page">
      <WorkspacePageHead
        title={t(draft ? "httpEdit" : "httpNew")}
        description={t("httpFormHint")}
        parent={{
          label: draft?.displayName ?? t("httpTools"),
          onBack: back,
          disabled: action.pending,
        }}
        actions={
          <Button type="primary" form={formId} htmlType="submit" loading={action.pending}>
            {t("saveDraft")}
          </Button>
        }
      />
      <Card title={t("httpSettings")}>
        <form
          id={formId}
          onSubmit={submit}
          onInvalid={(event) => {
            const parent = (event.target as HTMLElement).closest("details");
            if (parent) parent.open = true;
          }}
        >
          <fieldset disabled={action.pending} className="tool-form-fields">
            <label htmlFor={`${formId}-displayName`} className="agent-field">
              <span>{t("name")}</span>
              <Input
                id={`${formId}-displayName`}
                required
                name="displayName"
                defaultValue={draft?.displayName}
                {...describe("displayName")}
              />
            </label>
            <div className="agent-field">
              <span>{t("httpAddress")}</span>
              <div className="http-address">
                <select
                  aria-label={t("httpMethod")}
                  disabled={locked}
                  value={method}
                  onChange={(e) => {
                    setMethod(e.target.value as Spec["method"]);
                    setReadOnly(false);
                  }}
                >
                  {["GET", "POST", "PUT", "PATCH"].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
                <Input
                  aria-label={t("httpUrl")}
                  name="url"
                  required
                  placeholder="https://api.example.invalid/orders/{id}"
                  readOnly={locked}
                  value={url}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setUrl(raw);
                    if (
                      raw.endsWith("}") &&
                      !rows.some((r) => r.location === "path" && !raw.includes(`{${r.name}}`))
                    )
                      syncUrl(raw);
                  }}
                  onBlur={() => {
                    if (!locked) syncUrl(url);
                  }}
                  {...describe("url")}
                />
              </div>
              <small>{t(locked ? "httpLocked" : "httpUrlHint")}</small>
            </div>
            <label htmlFor={`${formId}-description`} className="agent-field">
              <span>{t("httpDescription")}</span>
              <Input.TextArea
                id={`${formId}-description`}
                rows={2}
                required
                name="description"
                placeholder={t("httpDescribe")}
                defaultValue={spec?.description}
                {...describe("description")}
              />
            </label>
            <div className="http-actions">
              <strong>{t("httpParams")}</strong>
              <Button
                size="small"
                onClick={() =>
                  setRows((old) => [
                    ...old,
                    makeRow({
                      name: "",
                      source: "model",
                      type: "string",
                      required: true,
                      location: method === "GET" ? "query" : "body",
                    }),
                  ])
                }
              >
                {t("httpAdd")}
              </Button>
            </div>
            {!rows.length && <small>{t("httpNoParams")}</small>}
            {rows.map((row) => (
              <div className="http-param" key={row.key}>
                <div className="http-param-line">
                  <label htmlFor={`${formId}-${row.key}-name`} className="agent-field">
                    <span>
                      {t("httpParam")} <Tag>{t(locations[location(row)])}</Tag>
                    </span>
                    <Input
                      id={`${formId}-${row.key}-name`}
                      name={row.key}
                      required
                      readOnly={row.location === "path"}
                      value={row.name}
                      onChange={(e) => update(row.key, { name: e.target.value })}
                      {...describe(row.key)}
                    />
                  </label>
                  <label className="agent-field">
                    <span>{t("httpSource")}</span>
                    <select
                      value={row.source}
                      onChange={(e) => update(row.key, { source: e.target.value as Row["source"] })}
                    >
                      <option value="model">{t("httpModel")}</option>
                      <option value="fixed">{t("httpFixed")}</option>
                    </select>
                  </label>
                  {row.location !== "path" && (
                    <Button
                      size="small"
                      onClick={() => setRows((old) => old.filter((item) => item.key !== row.key))}
                    >
                      {t("remove")}
                    </Button>
                  )}
                </div>
                <div className="http-param-line">
                  <label className="agent-field">
                    <span>{t("httpType")}</span>
                    <select
                      value={row.type}
                      onChange={(e) =>
                        update(row.key, {
                          type: e.target.value as Row["type"],
                          ...(e.target.value === "boolean" ? { value: "true" } : {}),
                        })
                      }
                    >
                      {Object.entries(types).map(([k, label]) => (
                        <option key={k} value={k}>
                          {t(label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {row.source === "fixed" ? (
                    <label htmlFor={`${formId}-${row.key}-value`} className="agent-field">
                      <span>{t("httpFixed")}</span>
                      {row.type === "boolean" ? (
                        <select
                          id={`${formId}-${row.key}-value`}
                          value={row.value}
                          onChange={(e) => update(row.key, { value: e.target.value })}
                        >
                          <option value="true">{t("httpTrue")}</option>
                          <option value="false">{t("httpFalse")}</option>
                        </select>
                      ) : (
                        <Input
                          id={`${formId}-${row.key}-value`}
                          required
                          name={`${row.key}-value`}
                          value={row.value}
                          onChange={(e) => update(row.key, { value: e.target.value })}
                          {...describe(`${row.key}-value`)}
                        />
                      )}
                    </label>
                  ) : (
                    <>
                      <label htmlFor={`${formId}-${row.key}-note`} className="agent-field">
                        <span>{t("httpParamNote")}</span>
                        <Input
                          id={`${formId}-${row.key}-note`}
                          value={row.description}
                          onChange={(e) => update(row.key, { description: e.target.value })}
                        />
                      </label>
                      <label className="http-checkbox">
                        <input
                          type="checkbox"
                          disabled={row.location === "path"}
                          checked={row.required}
                          onChange={(e) => update(row.key, { required: e.target.checked })}
                        />
                        {t("httpRequired")}
                      </label>
                    </>
                  )}
                </div>
                {row.source === "fixed" && <small>{t("httpFixedHelp")}</small>}
                {row.location === "path" && <small>{t("httpPathHelp")}</small>}
              </div>
            ))}
            <label className="agent-field">
              <span>{t("httpAuth")}</span>
              <select
                disabled={locked}
                value={auth}
                onChange={(e) => setAuth(e.target.value as Spec["auth"]["kind"])}
              >
                <option value="none">{t("httpNoAuth")}</option>
                <option value="bearer">Bearer</option>
                <option value="header">{t("httpHeader")}</option>
                <option value="hmac_v1">Hoox HMAC v1</option>
              </select>
              {!locked && auth !== "none" && <small>{t("httpSecretHint")}</small>}
            </label>
            {auth === "header" && (
              <label htmlFor={`${formId}-header`} className="agent-field">
                <span>{t("httpHeaderName")}</span>
                <Input
                  id={`${formId}-header`}
                  name="header"
                  required
                  readOnly={locked}
                  defaultValue={spec?.auth.kind === "header" ? spec.auth.name : "X-API-Key"}
                  {...describe("header")}
                />
              </label>
            )}
            {auth === "hmac_v1" && (
              <a
                href="https://github.com/hooxing/hoox/blob/main/docs/reference/sdk-typescript.md"
                target="_blank"
                rel="noreferrer"
              >
                {t("httpVerify")}
              </a>
            )}
            <details className="tool-advanced">
              <summary>{t("advancedSettings")}</summary>
              <div className="tool-form-fields">
                {method === "POST" ? (
                  <label className="agent-field">
                    <span>{t("httpAction")}</span>
                    <select
                      value={readOnly ? "read_only" : "write"}
                      onChange={(e) => setReadOnly(e.target.value === "read_only")}
                    >
                      <option value="write">{t("writesData")}</option>
                      <option value="read_only">{t("readOnly")}</option>
                    </select>
                  </label>
                ) : (
                  <span>
                    {t("httpAction")} · {t(method === "GET" ? "readOnly" : "writesData")}
                  </span>
                )}
                <label htmlFor={`${formId}-paths`} className="agent-field">
                  <span>{t("httpPaths")}</span>
                  <Input.TextArea
                    id={`${formId}-paths`}
                    rows={3}
                    name="paths"
                    placeholder={"data.status\nitems[].name\nitems[0].price"}
                    defaultValue={spec?.resultPaths.join("\n")}
                    {...describe("paths")}
                  />
                  <small>{t("httpPathsHint")}</small>
                </label>
                <label htmlFor={`${formId}-timeout`} className="agent-field">
                  <span>{t("timeoutMs")}</span>
                  <Input
                    id={`${formId}-timeout`}
                    type="number"
                    required
                    min={100}
                    max={120000}
                    name="timeout"
                    defaultValue={draft?.timeoutMs ?? 10000}
                  />
                </label>
                <label htmlFor={`${formId}-limit`} className="agent-field">
                  <span>{t("responseLimitBytes")}</span>
                  <Input
                    id={`${formId}-limit`}
                    type="number"
                    required
                    min={1}
                    max={1048576}
                    name="limit"
                    defaultValue={draft?.maxResponseBytes ?? 65536}
                  />
                  <small>{t("httpLimit")}</small>
                </label>
                <label htmlFor={`${formId}-slug`} className="agent-field">
                  <span>{t("httpSlug")}</span>
                  <Input
                    id={`${formId}-slug`}
                    name="slug"
                    value={identifier}
                    onChange={(e) => setSlug(e.target.value)}
                    {...describe("slug")}
                  />
                  <small>http__{identifier}</small>
                </label>
              </div>
            </details>
            {problem && (
              <div id={`${formId}-error`} role="alert">
                <Alert type="error" title={problem.message} />
              </div>
            )}
            {action.error && <Alert type="error" title={action.error} />}
          </fieldset>
        </form>
      </Card>
    </section>
  );
}
