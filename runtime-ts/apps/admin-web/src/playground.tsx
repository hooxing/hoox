import { displayError } from "./admin-error-message.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import type { AdminAgentDefinitionList } from "@hoox/protocol";
import { Alert, Button, Empty, Input, Spin } from "antd";
import { type FormEvent, useId, useRef, useState } from "react";
import { agentStatusLabels, useAgentDefinitions, useAgentHistory } from "./agent-definitions.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import { startPlaygroundRun, type PlaygroundReceipt } from "./playground-api.js";
import { RunExplorerDetail } from "./run-explorer.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";

type PlaygroundProps = {
  readonly agentApi: AgentDefinitionApiContract;
  readonly runApi: RunExplorerApiContract;
};

export function PlaygroundPage({ agentApi, runApi }: PlaygroundProps) {
  const { t } = useAdminCopy();
  const list = useAgentDefinitions(agentApi);
  if (list.isError)
    return (
      <Alert
        type="error"
        showIcon
        title={displayError(list.error, t)}
        action={<Button onClick={() => void list.refetch()}>{t("retry")}</Button>}
      />
    );
  if (!list.data) return <Spin aria-label={t("readingAgentList")} />;
  if (!list.data.canManage)
    return <Alert type="warning" showIcon title={t("onlyTheAgentAdministratorCan")} />;
  if (!list.data.items.length) return <Empty description={t("agentPleaseCreateTheDraft")} />;
  return <PlaygroundWorkspace agentApi={agentApi} runApi={runApi} items={list.data.items} />;
}

function PlaygroundWorkspace({
  agentApi,
  runApi,
  items,
}: PlaygroundProps & { readonly items: AdminAgentDefinitionList["items"] }) {
  const { t } = useAdminCopy();
  const messageId = useId();
  const [definitionId, setDefinitionId] = useState("");
  const [revisionId, setRevisionId] = useState("");
  const [message, setMessage] = useState("");
  const [mocksJson, setMocksJson] = useState("{}");
  const [accepted, setAccepted] = useState<{ receipt: PlaygroundReceipt; version: string }>();
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(false);
  const key = useRef<string | undefined>(undefined);
  const history = useAgentHistory(agentApi, definitionId);
  const revision = history.data?.items.find(
    (item) => item.id === revisionId && item.status !== "revoked",
  );
  let mocks: Readonly<Record<string, unknown>> | undefined;
  try {
    const parsed: unknown = JSON.parse(mocksJson);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      mocks = parsed as Readonly<Record<string, unknown>>;
    }
  } catch {
    mocks = undefined;
  }
  const ready =
    !busy &&
    !history.isError &&
    revision !== undefined &&
    message.trim() !== "" &&
    mocks !== undefined;

  function resetSubmission() {
    key.current = undefined;
    setError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    try {
      // 响应丢失时沿用同一键；修改输入或成功受理后再生成新键。
      key.current ??= crypto.randomUUID();
      if (mocks === undefined) return;
      const result = await startPlaygroundRun(
        { definitionId, revisionId, message, mocks },
        key.current,
      );
      setAccepted({
        receipt: result,
        version: t("version6", revision.displayName, revision.revision),
      });
      setMessage("");
      key.current = undefined;
    } catch (reason) {
      setError(errorNotice(reason, adminNotice("somethingWentWrongPleaseTry22")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-page agent-page-wide workspace-page playground-page">
      <WorkspacePageHead title="Playground" description={t("selectTheAgentVersionAnd")} />
      <div className="playground-workspace">
        <div className="admin-card playground-form" onChange={resetSubmission}>
          <label className="agent-field">
            <span>Agent</span>
            <select
              aria-label="Agent"
              value={definitionId}
              disabled={busy}
              onChange={(event) => {
                setDefinitionId(event.target.value);
                setRevisionId("");
              }}
            >
              <option value="">{t("selectAgent")}</option>
              {items.map(({ definition, revision }) => (
                <option key={definition.id} value={definition.id}>
                  {revision?.displayName ?? (t === zh ? definition.id : t("agentNameUnavailable"))}
                </option>
              ))}
            </select>
          </label>
          <label className="agent-field">
            <span>{t("version4")}</span>
            <select
              aria-label={t("version4")}
              value={revisionId}
              disabled={busy || !history.data || history.isError}
              onChange={(event) => setRevisionId(event.target.value)}
            >
              <option value="">
                {!definitionId
                  ? t("selectFirstAgent")
                  : history.isLoading
                    ? t("readingVersion")
                    : history.data?.items.length === 0
                      ? t("noVersionAvailable2")
                      : t("selectVersion")}
              </option>
              {history.data?.items.map((item) => (
                <option key={item.id} value={item.id} disabled={item.status === "revoked"}>
                  {t("version7", item.revision, agentStatusLabels(t)[item.status])}
                </option>
              ))}
            </select>
          </label>
          {history.isError && (
            <Alert
              type="error"
              title={displayError(history.error, t)}
              action={<Button onClick={() => void history.refetch()}>{t("retry")}</Button>}
            />
          )}
          <details className="playground-advanced">
            <summary>{t("advancedSettings")}</summary>
            <label className="agent-field" htmlFor="playground-mocks">
              <span>{t("simulationToolReturnValueJson")}</span>
              <Input.TextArea
                id="playground-mocks"
                rows={6}
                spellCheck={false}
                value={mocksJson}
                disabled={busy}
                onChange={(event) => setMocksJson(event.target.value)}
                aria-describedby="playground-mocks-help"
              />
            </label>
            <p id="playground-mocks-help" className="playground-note">
              {t("keyToUseExternalTool")}
            </p>
          </details>
          {mocks === undefined && (
            <Alert type="error" showIcon title={t("theMockConfigurationMustBe")} />
          )}
        </div>
        <aside className="playground-trace" aria-label={t("executeTracks")}>
          {accepted ? (
            <>
              <p className="playground-trace-caption" role="status">
                {accepted.version}
              </p>
              <RunExplorerDetail
                key={`${accepted.receipt.tenantId}/${accepted.receipt.runId}`}
                api={runApi}
                tenantId={accepted.receipt.tenantId}
                runId={accepted.receipt.runId}
                live
              />
            </>
          ) : null}
        </aside>
        <form
          id="playground-run"
          className="admin-card playground-composer"
          onSubmit={(event) => void submit(event)}
          onChange={resetSubmission}
        >
          <label className="agent-field" htmlFor={messageId}>
            <Input.TextArea
              id={messageId}
              aria-label={t("userMessage")}
              rows={2}
              placeholder={t("enterTheQuestionToBe")}
              value={message}
              disabled={busy}
              onChange={(event) => setMessage(event.target.value)}
            />
          </label>
          {error && <Alert type="error" showIcon title={error} />}
          <Button type="primary" htmlType="submit" loading={busy} disabled={!ready}>
            {t("startRunning")}
          </Button>
        </form>
      </div>
    </div>
  );
}
