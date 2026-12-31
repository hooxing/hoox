import type { AdminMcpDraftDto, AdminMcpDraftSettings } from "@hoox/protocol";
import { Alert, Button, Card, Input, Space, Typography } from "antd";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminApiError } from "./api.js";
import { type AdminTranslate, useAdminCopy, zh } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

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
  navigation,
}: {
  navigation?: ReactNode;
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
        parent={{
          label: draft?.displayName ?? t("navMcp"),
          onBack: onCancel,
          disabled: action.pending,
        }}
        actions={
          <Button type="primary" htmlType="submit" form={formId} loading={action.pending}>
            {t("saveDraft")}
          </Button>
        }
      />
      {navigation}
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

export function HttpPreviewMovedPage({ navigation }: { navigation?: ReactNode }) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  return (
    <div className="admin-page agent-page-wide workspace-page external-page external-form-page">
      <WorkspacePageHead
        title={t("httpToolPreview")}
        description={t("httpToolPreviewMoved")}
        parent={{ label: t("navMcp"), onBack: () => navigate("/external-tools") }}
        actions={
          <Button onClick={() => navigate("/external-tools")}>{t("manageExternalTools")}</Button>
        }
      />
      {navigation}
    </div>
  );
}
