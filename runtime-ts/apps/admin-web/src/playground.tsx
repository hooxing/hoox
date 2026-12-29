import type { AdminAgentDefinitionList, AgentRevisionDto } from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Input, Spin } from "antd";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { displayError } from "./admin-error-message.js";
import {
  agentSessionKey,
  type RevisionSummaryItem,
  useAgentSessionIdentity,
} from "./agent-harness.js";
import { agentOptionLabel, selectableAgentOptions, toAgentOption } from "./agent-options.js";
import { agentRunPath } from "./agent-runs-view.js";
import { RevisionSelect } from "./agent-ui.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import { useAdminCopy, zh } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { type PlaygroundReceipt, startPlaygroundRun } from "./playground-api.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";
import { RunTrace } from "./run-trace.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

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
      <WorkspacePageHead title="Playground" />
      <StandalonePlayground agentApi={agentApi} runApi={runApi} definitions={list.data} />
    </div>
  );
}

function StandalonePlayground({
  agentApi,
  runApi,
  definitions,
}: PlaygroundProps & { readonly definitions: AdminAgentDefinitionList }) {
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
  const selected = history.data?.items.find(
    (item) => item.id === revisionId && item.status !== "revoked",
  );
  const revision = useQuery({
    queryKey: agentSessionKey(session, "revision", definitionId, revisionId),
    queryFn: () => agentApi.readAgentRevision(definitionId, revisionId),
    enabled: selected !== undefined,
    gcTime: 0,
  });

  return (
    <PlaygroundWorkspace
      key={session}
      definitionId={definitionId}
      revision={selected ? revision.data : undefined}
      externalToolOptions={definitions.externalToolOptions}
      runApi={runApi}
      disabled={history.isError || revision.isError}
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
                definitions.items.map((item) =>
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
          <div className="agent-field">
            <span>{t("version")}</span>
            <RevisionSelect
              ariaLabel={t("version")}
              items={(history.data?.items ?? []) as readonly RevisionSummaryItem[]}
              definitionId={definitionId}
              onlineRevisionId={history.data?.definition?.currentRevisionId}
              value={revisionId}
              disabled={busy || !history.data || history.isError}
              disableRevoked
              placeholder={
                !definitionId
                  ? t("selectAgentFirstPlayground")
                  : history.isLoading
                    ? t("loadingVersions")
                    : history.data?.items.length === 0
                      ? t("noVersionsAvailable")
                      : t("selectVersion")
              }
              onChange={setRevisionId}
            />
          </div>
          {history.isError && (
            <Alert
              type="error"
              title={displayError(history.error, t)}
              action={<Button onClick={() => void history.refetch()}>{t("retry")}</Button>}
            />
          )}
          {selected && revision.isError && (
            <Alert
              type="error"
              title={displayError(revision.error, t)}
              action={<Button onClick={() => void revision.refetch()}>{t("retry")}</Button>}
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
  externalToolOptions,
  runApi,
  disabled,
  selectors,
  startRun = startPlaygroundRun,
}: {
  readonly definitionId: string;
  readonly revision: AgentRevisionDto | undefined;
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly runApi: RunExplorerApiContract;
  readonly disabled: boolean;
  readonly selectors: (busy: boolean) => ReactNode;
  readonly startRun?: typeof startPlaygroundRun;
}) {
  const { locale, t } = useAdminCopy();
  const navigate = useNavigate();
  const messageId = useId();
  const mocksId = useId();
  const [message, setMessage] = useState("");
  const [mocksJson, setMocksJson] = useState("");
  const advanced = useRef<HTMLDetailsElement>(null);
  const [accepted, setAccepted] = useState<{ receipt: PlaygroundReceipt; version: string }>();
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(false);
  const submission = useRef<{ target: string; key: string } | undefined>(undefined);
  const tools = revision?.content.tools;
  const mockTools =
    tools?.mode === "configured"
      ? [
          ...tools.externalTools.map(({ versionId }) => ({
            key: versionId,
            name:
              externalToolOptions.find((option) => option.toolVersionId === versionId)
                ?.modelToolName ?? versionId,
          })),
          ...tools.clientTools.map(({ name }) => ({ key: name, name })),
        ]
      : [];
  const emptyMocks = mocksJson.trim() === "";
  let mocks: Readonly<Record<string, unknown>> | undefined;
  try {
    const parsed: unknown = JSON.parse(mockTools.length && !emptyMocks ? mocksJson : "{}");
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      mocks = parsed as Readonly<Record<string, unknown>>;
    }
  } catch {
    mocks = undefined;
  }
  const missingMocks = mockTools.filter(({ key }) => !Object.hasOwn(mocks ?? {}, key));
  const ready =
    !busy && !disabled && revision !== undefined && message.trim() !== "" && mocks !== undefined;

  function resetSubmission() {
    submission.current = undefined;
    setError(undefined);
  }

  function openMockSettings() {
    if (!advanced.current) return;
    advanced.current.open = true;
    document.getElementById(mocksId)?.focus();
  }

  function fillMockExample() {
    if (!emptyMocks) return;
    setMocksJson(
      JSON.stringify(Object.fromEntries(mockTools.map(({ key }) => [key, {}])), null, 2),
    );
    resetSubmission();
    openMockSettings();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || mocks === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      // 响应丢失时沿用同一键；修改输入或成功受理后再生成新键。
      const target = JSON.stringify([definitionId, revision.id]);
      if (submission.current?.target !== target) {
        submission.current = { target, key: crypto.randomUUID() };
      }
      const result = await startRun(
        { definitionId, revisionId: revision.id, message, mocks },
        submission.current.key,
      );
      setAccepted({
        receipt: result,
        version: t("agentVersionLabel", revision.content.displayName, revision.revision),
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
        {mockTools.length > 0 && (
          <details className="playground-advanced" ref={advanced}>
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
                aria-label={t("mockToolResults")}
                aria-describedby={`${mocksId}-help`}
              />
            </label>
            <p id={`${mocksId}-help`} className="playground-note">
              {t("mockToolResultsHint")}
            </p>
            {emptyMocks && (
              <Button
                className="playground-mock-example"
                size="small"
                disabled={busy}
                onClick={fillMockExample}
              >
                {t("fillMockExample")}
              </Button>
            )}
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
            <RunTrace
              key={`${accepted.receipt.tenantId}/${accepted.receipt.runId}`}
              api={runApi}
              tenantId={accepted.receipt.tenantId}
              runId={accepted.receipt.runId}
              embedded
              onOpenFullRun={() =>
                navigate(
                  agentRunPath(definitionId, accepted.receipt.tenantId, accepted.receipt.runId),
                  { state: { runBack: t("runsBackToConversation") } },
                )
              }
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
        {missingMocks.length > 0 && (
          <Alert
            className="playground-mock-notice"
            type="warning"
            showIcon
            title={t("playgroundMockRequired")}
            description={
              <>
                <p>{new Intl.ListFormat(locale).format(missingMocks.map(({ name }) => name))}</p>
                <Button size="small" disabled={busy} onClick={openMockSettings}>
                  {t("openMockSettings")}
                </Button>
              </>
            }
          />
        )}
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
