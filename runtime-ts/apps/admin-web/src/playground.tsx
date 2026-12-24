import { displayError } from "./admin-error-message.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { zh, useAdminCopy } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import type { AdminAgentDefinitionList, AdminAgentRevisionHistory } from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Input, Spin } from "antd";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { agentSessionKey, useAgentSessionIdentity } from "./agent-harness.js";
import { agentOptionLabel, selectableAgentOptions, toAgentOption } from "./agent-options.js";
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
  const { session } = useAgentSessionIdentity(agentApi);
  const list = useQuery({
    queryKey: agentSessionKey(session, "definitions"),
    queryFn: () => agentApi.listAgentDefinitions(),
    gcTime: 0,
  });
  if (list.isError)
    return (
      <Alert
        type="error"
        showIcon
        title={displayError(list.error, t)}
        action={<Button onClick={() => void list.refetch()}>{t("retry")}</Button>}
      />
    );
  if (!list.data) return <Spin aria-label={t("loadingAgents")} />;
  if (!list.data.canManage)
    return <Alert type="warning" showIcon title={t("playgroundAdminsOnly")} />;
  if (!list.data.items.length) return <Empty description={t("noAgentsToTry")} />;
  return (
    <div className="admin-page agent-page-wide workspace-page playground-page">
      <WorkspacePageHead title="Playground" description={t("playgroundIntro")} />
      <StandalonePlayground agentApi={agentApi} runApi={runApi} items={list.data.items} />
    </div>
  );
}

function StandalonePlayground({
  agentApi,
  runApi,
  items,
}: PlaygroundProps & { readonly items: AdminAgentDefinitionList["items"] }) {
  const { t } = useAdminCopy();
  const { session } = useAgentSessionIdentity(agentApi);
  const [definitionId, setDefinitionId] = useState("");
  const [revisionId, setRevisionId] = useState("");
  const history = useQuery({
    queryKey: agentSessionKey(session, "history", definitionId),
    queryFn: () => agentApi.listAgentRevisions(definitionId),
    enabled: definitionId !== "",
    gcTime: 0,
  });

  return (
    <PlaygroundWorkspace
      key={session}
      definitionId={definitionId}
      revision={history.data?.items.find(
        (item) => item.id === revisionId && item.status !== "revoked",
      )}
      runApi={runApi}
      disabled={history.isError}
      selectors={(busy) => (
        <>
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
              {selectableAgentOptions(
                items.map((item) =>
                  toAgentOption(
                    item,
                    item.revision?.displayName ??
                      (t === zh ? item.definition.id : t("agentNameUnavailable")),
                  ),
                ),
                [definitionId],
              ).map((option) => (
                <option key={option.id} value={option.id}>
                  {agentOptionLabel(option, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="agent-field">
            <span>{t("version")}</span>
            <select
              aria-label={t("version")}
              value={revisionId}
              disabled={busy || !history.data || history.isError}
              onChange={(event) => setRevisionId(event.target.value)}
            >
              <option value="">
                {!definitionId
                  ? t("selectAgentFirstPlayground")
                  : history.isLoading
                    ? t("loadingVersions")
                    : history.data?.items.length === 0
                      ? t("noVersionsAvailable")
                      : t("selectVersion")}
              </option>
              {history.data?.items.map((item) => (
                <option key={item.id} value={item.id} disabled={item.status === "revoked"}>
                  {t("versionOptionLabel", item.revision, t(item.status))}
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
        </>
      )}
    />
  );
}

export function PlaygroundWorkspace({
  definitionId,
  revision,
  runApi,
  disabled,
  showMocks = true,
  selectors,
  startRun = startPlaygroundRun,
}: {
  readonly definitionId: string;
  readonly revision: AdminAgentRevisionHistory["items"][number] | undefined;
  readonly runApi: RunExplorerApiContract;
  readonly disabled: boolean;
  readonly showMocks?: boolean;
  readonly selectors: (busy: boolean) => ReactNode;
  readonly startRun?: typeof startPlaygroundRun;
}) {
  const { t } = useAdminCopy();
  const messageId = useId();
  const mocksId = useId();
  const [message, setMessage] = useState("");
  const [mocksJson, setMocksJson] = useState("{}");
  const [accepted, setAccepted] = useState<{ receipt: PlaygroundReceipt; version: string }>();
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(false);
  const submission = useRef<{ target: string; key: string } | undefined>(undefined);
  let mocks: Readonly<Record<string, unknown>> | undefined;
  try {
    const parsed: unknown = JSON.parse(showMocks ? mocksJson : "{}");
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      mocks = parsed as Readonly<Record<string, unknown>>;
    }
  } catch {
    mocks = undefined;
  }
  const ready =
    !busy && !disabled && revision !== undefined && message.trim() !== "" && mocks !== undefined;

  function resetSubmission() {
    submission.current = undefined;
    setError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || mocks === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      // 响应丢失时沿用同一键；修改输入或成功受理后再生成新键。
      const target = JSON.stringify([definitionId, revision.id, showMocks]);
      if (submission.current?.target !== target) {
        submission.current = { target, key: crypto.randomUUID() };
      }
      const result = await startRun(
        { definitionId, revisionId: revision.id, message, mocks },
        submission.current.key,
      );
      setAccepted({
        receipt: result,
        version: t("agentVersionLabel", revision.displayName, revision.revision),
      });
      setMessage("");
      submission.current = undefined;
    } catch (reason) {
      setError(errorNotice(reason, adminNotice("runStartError")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="playground-workspace">
      <div className="admin-card playground-form" onChange={resetSubmission}>
        {selectors(busy)}
        {showMocks && (
          <details className="playground-advanced">
            <summary>{t("advancedSettings")}</summary>
            <label className="agent-field" htmlFor={mocksId}>
              <span>{t("mockToolResults")}</span>
              <Input.TextArea
                id={mocksId}
                rows={6}
                spellCheck={false}
                value={mocksJson}
                disabled={busy}
                onChange={(event) => setMocksJson(event.target.value)}
                aria-describedby={`${mocksId}-help`}
              />
            </label>
            <p id={`${mocksId}-help`} className="playground-note">
              {t("mockToolResultsHint")}
            </p>
          </details>
        )}
        {mocks === undefined && <Alert type="error" showIcon title={t("mockConfigInvalid")} />}
      </div>
      <aside className="playground-trace" aria-label={t("executionTrace")}>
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
            placeholder={t("userMessagePlaceholder")}
            value={message}
            disabled={busy}
            onChange={(event) => setMessage(event.target.value)}
          />
        </label>
        {error && <Alert type="error" showIcon title={error} />}
        <Button type="primary" htmlType="submit" loading={busy} disabled={!ready}>
          {t("startRun")}
        </Button>
      </form>
    </div>
  );
}
