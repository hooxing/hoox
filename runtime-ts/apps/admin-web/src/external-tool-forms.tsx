import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import type { AdminHttpToolPreview, AdminMcpDraftDto, AdminMcpDraftSettings } from "@hoox/protocol";
import { Alert, Button, Card, Input, Space, Typography } from "antd";
import { type FormEvent, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminApiError } from "./api.js";
import type { ExternalToolApiContract } from "./control-api.js";

function errorText(error: unknown, t: AdminTranslate = zh) {
  if (error instanceof AdminApiError && error.status === 400) {
    return t("submitInvalidCheckFields");
  }
  return adminErrorMessage(error, t);
}

export function useToolAction() {
  const { t } = useAdminCopy();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(errorText(reason, t));
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return { pending, run, error, setError };
}

const value = (data: FormData, key: string) => String(data.get(key) ?? "");

export function McpSettingsForm({
  draft,
  onSave,
  onCancel,
}: {
  draft?: AdminMcpDraftDto;
  onSave: (settings: AdminMcpDraftSettings) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useAdminCopy();
  const formId = useId();
  const action = useToolAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const effect = value(data, "sideEffect");
    void action.run(() =>
      onSave({
        displayName: value(data, "displayName").trim(),
        serverName: value(data, "serverName"),
        endpoint: value(data, "endpoint").trim(),
        timeoutMs: Number(data.get("timeoutMs")),
        maxResponseBytes: Number(data.get("maxResponseBytes")),
        sideEffect: effect === "read_only" || effect === "destructive" ? effect : "write",
        idempotent: data.has("idempotent"),
      }),
    );
  }
  return (
    <section className="admin-page agent-page-wide workspace-page external-page external-form-page">
      <WorkspacePageHead
        title={draft ? t("editMcpDraft") : t("newMcpDraft")}
        description={t("mcpDraftFormHint")}
        parent={{
          label: draft?.displayName ?? t("navExternalTools"),
          onBack: onCancel,
          disabled: action.pending,
        }}
        actions={
          <Button type="primary" htmlType="submit" form={formId} loading={action.pending}>
            {t("saveDraft")}
          </Button>
        }
      />{" "}
      <Card title={t("connectionSettings")}>
        <form id={formId} onSubmit={submit}>
          <fieldset className="tool-form-fields" disabled={action.pending}>
            <label htmlFor={`${formId}-displayName`} className="agent-field">
              <span>{t("displayName")}</span>
              <Input
                id={`${formId}-displayName`}
                name="displayName"
                required
                maxLength={200}
                defaultValue={draft?.displayName}
              />
            </label>
            <label htmlFor={`${formId}-serverName`} className="agent-field">
              <span>{t("serviceId")}</span>
              <Input
                id={`${formId}-serverName`}
                name="serverName"
                required
                pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}"
                defaultValue={draft?.serverName}
              />
              <small>{t("serviceIdHint")}</small>
            </label>
            <label htmlFor={`${formId}-endpoint`} className="agent-field">
              <span>{t("httpsEndpoint")}</span>
              <Input
                id={`${formId}-endpoint`}
                name="endpoint"
                type="url"
                required
                pattern="https://.+"
                maxLength={2048}
                readOnly={draft?.credentialConfigured}
                defaultValue={draft?.endpoint}
                placeholder="https://mcp.example.invalid/tools"
              />
              {draft?.credentialConfigured && <small>{t("endpointBoundToCredential")}</small>}
            </label>
            <details className="tool-advanced">
              <summary>{t("advancedConnectionSettings")}</summary>
              <Space wrap>
                <label htmlFor={`${formId}-timeoutMs`} className="agent-field">
                  <span>{t("timeoutMs")}</span>
                  <Input
                    type="number"
                    id={`${formId}-timeoutMs`}
                    name="timeoutMs"
                    required
                    min={100}
                    max={120000}
                    defaultValue={draft?.timeoutMs ?? 10000}
                  />
                </label>
                <label htmlFor={`${formId}-maxResponseBytes`} className="agent-field">
                  <span>{t("responseLimitBytes")}</span>
                  <Input
                    type="number"
                    id={`${formId}-maxResponseBytes`}
                    name="maxResponseBytes"
                    required
                    min={1}
                    max={1048576}
                    defaultValue={draft?.maxResponseBytes ?? 65536}
                  />
                </label>
              </Space>
            </details>
            <label className="agent-field">
              <span>{t("toolCapabilities")}</span>
              <select name="sideEffect" defaultValue={draft?.sideEffect ?? "write"}>
                <option value="read_only">{t("readOnly")}</option>
                <option value="write">{t("writesData")}</option>
                <option value="destructive">{t("deletesData")}</option>
              </select>
              <small>{t("capabilitiesHint")}</small>
            </label>
            <label>
              <input type="checkbox" name="idempotent" defaultChecked={draft?.idempotent} />
              {t("idempotentHint", " ")}
            </label>
            {!draft && (
              <Typography.Text type="secondary">{t("credentialAfterSave")}</Typography.Text>
            )}
            {action.error && <Alert type="error" title={action.error} />}
          </fieldset>
        </form>
      </Card>
    </section>
  );
}

export function HttpPreviewPage({ api }: { api: ExternalToolApiContract }) {
  const { t } = useAdminCopy();
  const [mode, setMode] = useState<"endpoint" | "openapi">("endpoint");
  const [preview, setPreview] = useState<AdminHttpToolPreview>();
  const navigate = useNavigate();
  const formId = useId();
  const action = useToolAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPreview(undefined);
    let object: Record<string, unknown>;
    try {
      object = JSON.parse(value(data, "json"));
      if (!object || typeof object !== "object" || Array.isArray(object)) throw new TypeError();
    } catch {
      action.setError(t("enterValidJsonObject"));
      return;
    }
    const common = {
      toolName: value(data, "toolName").trim(),
      description: value(data, "description").trim(),
    };
    void action.run(async () =>
      setPreview(
        await api.previewHttpTool(
          mode === "openapi"
            ? { ...common, mode, document: object }
            : {
                ...common,
                mode,
                inputSchema: object,
                endpoint: value(data, "endpoint").trim(),
                method: data.get("method") === "GET" ? "GET" : "POST",
              },
        ),
      ),
    );
  }
  return (
    <div className="admin-page agent-page-wide workspace-page external-page external-form-page">
      <WorkspacePageHead
        title={t("httpToolPreview")}
        description={t("httpToolPreviewHint")}
        parent={{ label: t("navExternalTools"), onBack: () => navigate("/external-tools") }}
        actions={
          <Button type="primary" htmlType="submit" form={formId} loading={action.pending}>
            {t("generatePreview")}
          </Button>
        }
      />{" "}
      <Card title={t("toolDeclaration")}>
        <form
          id={formId}
          onSubmit={submit}
          onChange={() => {
            setPreview(undefined);
            action.setError("");
          }}
        >
          <fieldset className="tool-form-fields" disabled={action.pending}>
            <label className="agent-field">
              <span>{t("declarationMethod")}</span>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value === "openapi" ? "openapi" : "endpoint")}
              >
                <option value="endpoint">{t("singleEndpoint")}</option>
                <option value="openapi">{t("openApiSnippet")}</option>
              </select>
            </label>
            <label htmlFor={`${formId}-toolName`} className="agent-field">
              <span>{t("toolName")}</span>
              <Input id={`${formId}-toolName`} name="toolName" required maxLength={64} />
            </label>
            <label htmlFor={`${formId}-description`} className="agent-field">
              <span>{t("toolDescriptionLabel")}</span>
              <Input id={`${formId}-description`} name="description" maxLength={2048} />
            </label>
            {mode === "endpoint" && (
              <>
                <label htmlFor={`${formId}-endpoint`} className="agent-field">
                  <span>{t("httpsEndpoint")}</span>
                  <Input
                    id={`${formId}-endpoint`}
                    name="endpoint"
                    type="url"
                    required
                    pattern="https://.+"
                  />
                </label>
                <label className="agent-field">
                  <span>{t("httpMethod")}</span>
                  <select name="method">
                    <option>GET</option>
                    <option>POST</option>
                  </select>
                </label>
              </>
            )}
            <label htmlFor={`${formId}-json`} className="agent-field">
              <span>
                {mode === "openapi" ? t("openApiSnippet") : t("parameterSchema")}
                {t === zh ? "（JSON）" : " (JSON)"}
              </span>
              <Input.TextArea
                key={mode}
                id={`${formId}-json`}
                name="json"
                rows={6}
                required
                defaultValue={
                  mode === "endpoint"
                    ? '{"type":"object","properties":{},"additionalProperties":false}'
                    : ""
                }
              />
            </label>
            {action.error && <Alert type="error" title={action.error} />}
          </fieldset>
        </form>
      </Card>
      {preview && (
        <Card title={preview.modelToolName}>
          <div className="agent-fields">
            <strong>
              {preview.method} {preview.endpoint}
            </strong>
            <span>{preview.description}</span>
            <span>{t("parameterSchemaSummary", preview.inputSchemaDigest)}</span>
            <pre>{JSON.stringify(preview.inputSchema, null, 2)}</pre>
          </div>
        </Card>
      )}
    </div>
  );
}
