import {
  httpToolModelSchema,
  MAX_EXTERNAL_TOOL_SCHEMA_DEPTH,
  parseHttpToolAddress,
} from "@hoox/domain/http-tool-spec";
import type { AdminHttpDraftDto, AdminHttpDraftSettings } from "@hoox/protocol";
import { Alert, Button, Card, Input, Tag } from "antd";
import { type FormEvent, useId, useState } from "react";
import { useToolAction } from "./external-tool-forms.js";
import { useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

type Spec = AdminHttpDraftSettings["httpSpec"];
type Param = Spec["parameters"][number];
type Shape = Extract<Param, { type: "array" }>["items"];
interface ShapeRow {
  key: string;
  name: string;
  type: Param["type"];
  required: boolean;
  description: string;
  fields: ShapeRow[];
  items?: ShapeRow;
}
interface Row extends ShapeRow {
  location: Param["location"];
  source: Param["source"];
  value: string;
  fixedQuery: boolean;
}
const types = {
  string: "httpText",
  integer: "httpInteger",
  number: "httpNumber",
  boolean: "httpBoolean",
  object: "httpObject",
  array: "httpArray",
} as const;
export const locations = { path: "httpPath", query: "httpQuery", body: "httpBody" } as const;
function makeShape(shape: Shape = { type: "string" }, name = "", required = true): ShapeRow {
  return {
    key: crypto.randomUUID(),
    name,
    required,
    type: shape.type,
    description: shape.description ?? "",
    fields:
      shape.type === "object"
        ? shape.fields.map((field) => makeShape(field.shape, field.name, field.required))
        : [],
    ...(shape.type === "array" ? { items: makeShape(shape.items) } : {}),
  };
}
function makeRow(p: Param): Row {
  return {
    ...makeShape(p, p.name, p.source === "fixed" || p.required),
    location: p.location,
    source: p.source,
    value: p.source === "fixed" ? String(p.value) : "",
    fixedQuery: p.location === "query" && p.source === "fixed",
  };
}
function encodeShape(row: ShapeRow): Shape {
  const description = row.description.trim();
  const common = description ? { description } : {};
  if (row.type === "object")
    return {
      ...common,
      type: row.type,
      fields: row.fields.map((field) => ({
        name: field.name.trim(),
        required: field.required,
        shape: encodeShape(field),
      })),
    };
  if (row.type === "array")
    return {
      ...common,
      type: row.type,
      items: row.items ? encodeShape(row.items) : { type: "string" },
    };
  return { ...common, type: row.type };
}
function isStructured(type: Shape["type"]): type is "object" | "array" {
  return type === "object" || type === "array";
}
function ShapeType({
  row,
  structured,
  update,
}: {
  row: ShapeRow;
  structured: boolean;
  update: (patch: Partial<ShapeRow>) => void;
}) {
  const { t } = useAdminCopy();
  return (
    <label className="agent-field">
      <span>{t("httpType")}</span>
      <select
        value={row.type}
        onChange={(event) => {
          const type = event.target.value as ShapeRow["type"];
          update({ type, ...(type === "array" && !row.items ? { items: makeShape() } : {}) });
        }}
      >
        {Object.entries(types).map(([type, label]) =>
          structured || row.type === type || (type !== "object" && type !== "array") ? (
            <option key={type} value={type}>
              {t(label)}
            </option>
          ) : null,
        )}
      </select>
    </label>
  );
}
function ShapeNote({ row, update }: { row: ShapeRow; update: (patch: Partial<ShapeRow>) => void }) {
  const { t } = useAdminCopy();
  const id = useId();
  return (
    <label htmlFor={id} className="agent-field">
      <span>{t("httpParamNote")}</span>
      <Input
        id={id}
        value={row.description}
        onChange={(event) => update({ description: event.target.value })}
      />
    </label>
  );
}
function ShapeChildren({
  row,
  depth,
  update,
}: {
  row: ShapeRow;
  depth: number;
  update: (patch: Partial<ShapeRow>) => void;
}) {
  const { t } = useAdminCopy();
  if (row.type !== "object" && row.type !== "array") return null;
  const item = row.type === "array";
  const children = item ? (row.items ? [row.items] : []) : row.fields;
  return (
    <div className="http-param-children">
      {children.map((child) => {
        const change = (patch: Partial<ShapeRow>) =>
          update(
            item
              ? { items: { ...child, ...patch } }
              : {
                  fields: row.fields.map((field) =>
                    field.key === child.key ? { ...field, ...patch } : field,
                  ),
                },
          );
        return (
          <div className="http-param" key={child.key}>
            <div className="http-param-line">
              {item ? (
                <strong>{t("httpArrayItem")}</strong>
              ) : (
                <label className="agent-field" htmlFor={child.key}>
                  <span>{t("httpParam")}</span>
                  <Input
                    id={child.key}
                    name={child.key}
                    required
                    value={child.name}
                    onChange={(event) => change({ name: event.target.value })}
                  />
                </label>
              )}
              {!item && (
                <Button
                  size="small"
                  onClick={() =>
                    update({ fields: row.fields.filter((field) => field.key !== child.key) })
                  }
                >
                  {t("remove")}
                </Button>
              )}
            </div>
            <div className="http-param-line">
              <ShapeType
                row={child}
                update={change}
                structured={depth + 1 < MAX_EXTERNAL_TOOL_SCHEMA_DEPTH}
              />
              <ShapeNote row={child} update={change} />
              {!item && (
                <label className="http-checkbox">
                  <input
                    type="checkbox"
                    checked={child.required}
                    onChange={(event) => change({ required: event.target.checked })}
                  />
                  {t("httpRequired")}
                </label>
              )}
            </div>
            <ShapeChildren row={child} depth={depth + 1} update={change} />
          </div>
        );
      })}
      {!item && depth < MAX_EXTERNAL_TOOL_SCHEMA_DEPTH && (
        <Button size="small" onClick={() => update({ fields: [...row.fields, makeShape()] })}>
          {t("httpAddField")}
        </Button>
      )}
    </div>
  );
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
export function scalarInput(type: Exclude<Param["type"], "object" | "array">, text: string) {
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
      const target = location(row);
      if (row.source === "model") {
        const shape = encodeShape(row);
        const model = { name, source: "model", required: row.required } as const;
        if (shape.type === "object" || shape.type === "array") {
          if (target !== "body") return fail(row.key, t("httpBadParam"));
          parameters.push({ ...model, ...shape, location: "body" });
        } else parameters.push({ ...model, ...shape, location: target });
      } else {
        if (isStructured(row.type)) return fail(row.key, t("httpBadParam"));
        const value = scalarInput(row.type, row.value);
        if (value === undefined || row.value === "")
          return fail(`${row.key}-value`, t("httpBadValue", name));
        parameters.push({ name, type: row.type, location: target, source: "fixed", value });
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
                      {!isStructured(row.type) && <option value="fixed">{t("httpFixed")}</option>}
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
                  <ShapeType
                    row={row}
                    structured={row.source === "model" && location(row) === "body"}
                    update={(patch) =>
                      update(row.key, {
                        ...patch,
                        ...(patch.type === "boolean" ? { value: "true" } : {}),
                      })
                    }
                  />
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
                      <ShapeNote row={row} update={(patch) => update(row.key, patch)} />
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
                <ShapeChildren row={row} depth={1} update={(patch) => update(row.key, patch)} />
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
