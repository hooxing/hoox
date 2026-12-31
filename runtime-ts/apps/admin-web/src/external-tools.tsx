import type {
  AdminExternalToolBatchDto,
  AdminMcpDraftDto,
  AdminMcpProbeReport,
} from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Space, Spin, Tag, Typography } from "antd";
import { type ReactNode, useId, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { displayError, operationDetail } from "./admin-error-message.js";
import type { ExternalToolApiContract } from "./control-api.js";
import { HttpPreviewMovedPage, McpSettingsForm, useToolAction } from "./external-tool-forms.js";
import { useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

export function ExternalToolsPage({
  api,
  httpPreview = false,
  navigation,
}: {
  api: ExternalToolApiContract;
  httpPreview?: boolean;
  navigation?: ReactNode;
}) {
  const { t } = useAdminCopy();
  const query = useQuery({
    queryKey: ["admin-external-tools"],
    queryFn: () => api.listExternalTools(),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const [params, setParams] = useSearchParams();
  const selected = params.get("draft");
  const setSelected = (draftId: string | undefined) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (draftId === undefined) next.delete("draft");
      else next.set("draft", draftId);
      return next;
    });
  const [creating, setCreating] = useState<string>();
  if (query.isError)
    return (
      <div className="admin-page agent-page-wide workspace-page external-page">
        <WorkspacePageHead title={t("navMcp")} />
        {navigation}
        <Alert
          type="error"
          showIcon
          title={displayError(query.error, t)}
          action={<Button onClick={() => void query.refetch()}>{t("retry")}</Button>}
        />
      </div>
    );
  if (!query.data)
    return (
      <div className="admin-page agent-page-wide workspace-page external-page">
        <WorkspacePageHead title={t("navMcp")} />
        {navigation}
        <Spin aria-label={t("loadingExternalTools")} />
      </div>
    );
  if (httpPreview) return <HttpPreviewMovedPage navigation={navigation} />;
  const refresh = async () => {
    await query.refetch();
  };
  const draft = query.data.drafts.find((d) => d.draftId === selected);
  if (creating)
    return (
      <McpSettingsForm
        navigation={navigation}
        onCancel={() => setCreating(undefined)}
        onSave={async (settings) => {
          const saved = await api.createMcpDraft({
            draftId: creating,
            expectedGeneration: 0,
            settings,
          });
          await refresh();
          setCreating(undefined);
          setSelected(saved.draftId);
        }}
      />
    );
  // 草稿或凭据的修订变化后，丢弃旧表单与探测报告，不能沿用之前的发布许可。
  if (draft)
    return (
      <DraftPanel
        key={`${draft.draftId}:${draft.generation}`}
        api={api}
        draft={draft}
        refresh={refresh}
        back={() => setSelected(undefined)}
        navigation={navigation}
      />
    );
  const empty = query.data.drafts.length === 0 && query.data.batches.length === 0;
  const createDraft = (
    <Button type="primary" onClick={() => setCreating(`mcp_${crypto.randomUUID()}`)}>
      {t("newMcpDraft")}
    </Button>
  );
  return (
    <div className="admin-page agent-page-wide workspace-page external-page">
      <WorkspacePageHead title={t("navMcp")} actions={empty ? undefined : createDraft} />
      {navigation}
      {empty ? (
        <Card title={t("noMcpServers")}>{createDraft}</Card>
      ) : (
        <>
          <Card title={t("mcpDrafts")}>
            {query.data.drafts.length === 0 ? (
              <Typography.Text type="secondary">{t("noMcpServers")}</Typography.Text>
            ) : (
              <ul className="agent-row-list">
                {query.data.drafts.map((d) => (
                  <li className="agent-row" key={d.draftId}>
                    <div className="agent-row-identity">
                      <strong>{d.displayName}</strong>
                      <span>
                        {d.serverName} · {d.endpoint}
                      </span>
                    </div>
                    {d.credentialConfigured && <Tag>{t("credentialConfigured")}</Tag>}
                    <Button onClick={() => setSelected(d.draftId)}>{t("manageDraft")}</Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={t("publishedBatches")}>
            {query.data.batches.length === 0 ? (
              <Typography.Text type="secondary">{t("noPublishedToolVersions")}</Typography.Text>
            ) : (
              query.data.batches.map((batch) => (
                <BatchPanel key={batch.batchId} api={api} batch={batch} refresh={refresh} />
              ))
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function DraftPanel({
  api,
  draft,
  refresh,
  back,
  navigation,
}: {
  api: ExternalToolApiContract;
  draft: AdminMcpDraftDto;
  refresh: () => Promise<void>;
  back: () => void;
  navigation?: ReactNode;
}) {
  const { t } = useAdminCopy();
  const [editing, setEditing] = useState(false);
  const [credentialEdit, setCredentialEdit] = useState<"write" | "clear">();
  const [report, setReport] = useState<AdminMcpProbeReport>();
  const formId = useId();
  const action = useToolAction();
  const generation = { expectedGeneration: draft.generation };
  if (editing)
    return (
      <McpSettingsForm
        navigation={navigation}
        draft={draft}
        onCancel={() => setEditing(false)}
        onSave={async (settings) => {
          await api.updateMcpDraft(draft.draftId, { ...generation, settings });
          await refresh();
          setEditing(false);
        }}
      />
    );
  function writeCredential(credential: string | null) {
    setReport(undefined);
    void action.run(async () => {
      await api.setMcpCredential(draft.draftId, { ...generation, credential });
      setCredentialEdit(undefined);
      await refresh();
    });
  }
  return (
    <div className="admin-page agent-page-wide workspace-page external-page">
      <WorkspacePageHead
        title={draft.displayName}
        description={
          <>
            {draft.serverName}
            {draft.credentialConfigured && <div>{t("httpMcpContent")}</div>}
          </>
        }
        parent={{ label: t("navMcp"), onBack: back, disabled: action.pending }}
        actions={
          <Button
            type="primary"
            disabled={
              action.pending ||
              !!credentialEdit ||
              !report?.publishable ||
              report.draftId !== draft.draftId ||
              report.generation !== draft.generation
            }
            onClick={() =>
              void action.run(async () => {
                await api.publishMcpDraft(draft.draftId, generation);
                await refresh();
                back();
              })
            }
          >
            {t("publishWholeBatch")}
          </Button>
        }
      />
      {navigation}
      <Card
        title={t("connectionSettings")}
        extra={
          <Button
            disabled={action.pending}
            onClick={() => {
              setEditing(true);
              setReport(undefined);
            }}
          >
            {t("editSettings")}
          </Button>
        }
      >
        <div className="agent-fields">
          <strong>{draft.endpoint}</strong>
          <span>{t("timeoutAndLimit", draft.timeoutMs, draft.maxResponseBytes)}</span>
          <Space wrap>
            {draft.credentialConfigured && <Tag>{t("credentialConfigured")}</Tag>}
            <Button disabled={action.pending} onClick={() => setCredentialEdit("write")}>
              {draft.credentialConfigured ? t("replaceCredential") : t("writeCredential")}
            </Button>
            {draft.credentialConfigured && (
              <Button disabled={action.pending} onClick={() => setCredentialEdit("clear")}>
                {t("clearCredential")}
              </Button>
            )}
          </Space>
          {credentialEdit === "write" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const field = e.currentTarget.elements.namedItem("credential") as HTMLInputElement;
                // 提交后无论成功与否都清空输入，不把凭据保存在组件或查询缓存里。
                const credential = field.value;
                field.value = "";
                writeCredential(credential);
              }}
            >
              <fieldset className="tool-form-fields" disabled={action.pending}>
                <label htmlFor={`${formId}-credential`} className="agent-field">
                  <span>{t("newCredentialWriteOnly")}</span>
                  <input
                    className="tool-credential"
                    id={`${formId}-credential`}
                    name="credential"
                    type="password"
                    autoComplete="new-password"
                    required
                    maxLength={8192}
                  />
                </label>
                <Space>
                  <Button htmlType="submit">{t("saveCredential")}</Button>
                  <Button onClick={() => setCredentialEdit(undefined)}>{t("cancel")}</Button>
                </Space>
              </fieldset>
            </form>
          )}
          {credentialEdit === "clear" && (
            <Alert
              type="warning"
              title={t("clearCredentialNote")}
              action={
                <Space>
                  <Button disabled={action.pending} danger onClick={() => writeCredential(null)}>
                    {t("confirmClear")}
                  </Button>
                  <Button disabled={action.pending} onClick={() => setCredentialEdit(undefined)}>
                    {t("cancel")}
                  </Button>
                </Space>
              }
            />
          )}
        </div>
      </Card>
      <Card title={t("checkAndPublish")}>
        <div className="agent-fields">
          <Typography.Text type="secondary">{t("recheckOnPublish")}</Typography.Text>
          <Space wrap>
            <Button
              disabled={action.pending || !!credentialEdit}
              onClick={() => {
                setReport(undefined);
                void action.run(async () =>
                  setReport(await api.probeMcpDraft(draft.draftId, generation)),
                );
              }}
            >
              {t("checkDraft")}
            </Button>
          </Space>
          {report && (
            <>
              <Alert
                type={report.publishable ? "success" : "warning"}
                title={
                  (report.failure
                    ? operationDetail(report.failure.message, report.failure.code, t)
                    : undefined) ??
                  (report.publishable ? t("allToolsPassedChecks") : t("toolListNotPublishable"))
                }
              />
              <ul className="agent-row-list">
                {report.tools.map((tool, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 拒绝项可能重名或无名称；整份报告只读且总是整体替换。
                  <li className="agent-row" key={`${index}:${tool.remoteToolName ?? ""}`}>
                    <Tag color={tool.accepted ? "default" : "error"}>
                      {tool.accepted ? t("passed") : t("reject")}
                    </Tag>
                    <strong>{tool.remoteToolName ?? t("unnamedTool")}</strong>
                    <span>{tool.accepted ? tool.modelToolName : tool.reasonMessage}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </Card>
      {action.error && (
        <Alert
          type="error"
          showIcon
          title={action.error}
          action={<Button onClick={() => void refresh()}>{t("refreshDraft")}</Button>}
        />
      )}
    </div>
  );
}

function BatchPanel({
  api,
  batch,
  refresh,
}: {
  api: ExternalToolApiContract;
  batch: AdminExternalToolBatchDto;
  refresh: () => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const [revoking, setRevoking] = useState(false);
  const formId = useId();
  const action = useToolAction();
  return (
    <details className="tool-batch">
      <summary>
        <strong>{batch.displayName}</strong>
        {t("toolCountSuffix", batch.tools.length, " ")}
        {batch.revoked && <Tag color="error">{t("revoked")}</Tag>}
      </summary>
      <div className="agent-fields">
        <Typography.Text type="secondary">{batch.endpoint}</Typography.Text>
        <ul className="agent-row-list">
          {batch.tools.map((tool) => (
            <li className="agent-row" key={tool.toolVersionId}>
              <div className="agent-row-identity">
                <strong>{tool.modelToolName}</strong>
                <span>{tool.description}</span>
                <small>
                  {t("versionIdRemoteName", tool.toolVersionId)}
                  {tool.remoteToolName ?? "—"}
                </small>
              </div>
            </li>
          ))}
        </ul>
        {batch.revoked ? (
          <span>
            {t("revokeReasonColon")}
            {batch.revocationReason ?? t("notRecorded")}
          </span>
        ) : revoking ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get("reason")).trim();
              if (!reason) {
                action.setError(t("revokeReasonRequired"));
                return;
              }
              void action.run(async () => {
                await api.revokeToolBatch(batch.batchId, { reason });
                await refresh();
                setRevoking(false);
              });
            }}
          >
            <fieldset className="tool-form-fields" disabled={action.pending}>
              <Alert type="warning" title={t("revokeBatchConsequence")} />
              <label htmlFor={`${formId}-reason`} className="agent-field">
                <span>{t("revokeReasonLabel")}</span>
                <Input id={`${formId}-reason`} name="reason" maxLength={500} required />
              </label>
              <Space>
                <Button danger htmlType="submit" loading={action.pending}>
                  {t("confirmRevoke")}
                </Button>
                <Button onClick={() => setRevoking(false)}>{t("cancel")}</Button>
              </Space>
            </fieldset>
          </form>
        ) : (
          <div>
            <Button danger onClick={() => setRevoking(true)}>
              {t("revokeBatch")}
            </Button>
          </div>
        )}
        {action.error && <Alert type="error" title={action.error} />}
      </div>
    </details>
  );
}
