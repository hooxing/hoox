import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AdminPublishAgentRevisionWithGatesResult,
  AdminSetAgentAvailability,
  AgentDefinitionDto,
  AgentPinnedModelReferenceDto,
  AgentRevisionContentDto,
  AgentRevisionDto,
  AgentRevisionSection,
  EvaluationSuite,
} from "@hoox/protocol";
import { agentRevisionChangedFields } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { type FormEvent, useId, useRef, useState } from "react";
import {
  AgentDefinitionEditor,
  AvailabilityFields,
  allTenants,
  availabilityText,
  parseAvailability,
} from "./agent-definition-editor.js";
import { AgentEvaluationGatesPanel, AgentPublishGateModal } from "./agent-evaluation-gates.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  formatBpsAsPercent,
  formatPassRate,
  gateStateInfo,
} from "./evaluation-redesign-session.js";

export const agentStatusLabels = {
  draft: "草稿",
  published: "已发布",
  disabled: "已停用",
  revoked: "已撤销",
} as const;
const listKey = ["admin-agent-definitions"] as const;
const historyKey = (id: string) => ["admin-agent-history", id] as const;

export function useAgentDefinitions(api: AgentDefinitionApiContract) {
  return useQuery({
    queryKey: listKey,
    queryFn: () => api.listAgentDefinitions(),
    gcTime: 0,
    staleTime: 0,
  });
}

export function useAgentHistory(api: AgentDefinitionApiContract, id: string) {
  return useQuery({
    queryKey: historyKey(id),
    queryFn: () => api.listAgentRevisions(id),
    enabled: id !== "",
    gcTime: 0,
    staleTime: 0,
  });
}

function RevisionStatus({ status }: { readonly status: keyof typeof agentStatusLabels }) {
  return (
    <Tag color={status === "published" ? "success" : status === "revoked" ? "error" : "default"}>
      {agentStatusLabels[status]}
    </Tag>
  );
}

export function AgentDefinitionsPage({
  api,
  destination,
  evaluationRedesignApi,
  onOpen,
  onBack,
  onOpenSuite,
  onOpenLaunch,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly destination:
    | { readonly kind: "list" | "create" }
    | { readonly kind: "detail"; readonly id: string };
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract | undefined;
  readonly onOpen: (id?: string) => void;
  readonly onBack: () => void;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
}) {
  const query = useAgentDefinitions(api);
  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState<string>();
  if (query.isError)
    return (
      <Alert
        type="error"
        showIcon
        title={query.error.message}
        action={<Button onClick={() => void query.refetch()}>重试</Button>}
      />
    );
  if (!query.data) return <Spin aria-label="正在读取 Agent 列表" />;
  const {
    items,
    canManage,
    builtinToolLimit,
    pinnedModelOptions,
    externalToolOptions,
    skillOptions,
  } = query.data;
  if (destination.kind === "create") {
    return canManage ? (
      <CreateAgent
        api={api}
        builtinToolLimit={builtinToolLimit}
        pinnedModelOptions={pinnedModelOptions}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        onOpen={onOpen}
        onBack={onBack}
      />
    ) : (
      <Alert type="warning" showIcon title="当前账号只有已发布版本的读取权限。" />
    );
  }
  if (destination.kind === "detail") {
    return (
      <AgentHistory
        key={destination.id}
        api={api}
        id={destination.id}
        canManage={canManage}
        builtinToolLimit={builtinToolLimit}
        pinnedModelOptions={pinnedModelOptions}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        evaluationRedesignApi={evaluationRedesignApi}
        onBack={onBack}
        onOpenSuite={onOpenSuite}
        onOpenLaunch={onOpenLaunch}
      />
    );
  }
  return (
    <div className="agent-page">
      <div className="agent-page-heading">
        <div>
          <Typography.Title level={2}>Agent 列表</Typography.Title>
          <Typography.Text type="secondary">
            在平台维护 Agent 定义、版本和 Tenant 可用范围。
          </Typography.Text>
        </div>
        {canManage && (
          <Space>
            <Button onClick={() => setImportOpen(true)}>导入 YAML</Button>
            <Button type="primary" onClick={() => onOpen()}>
              新建 Agent
            </Button>
          </Space>
        )}
      </div>
      {importResult && <Alert type="success" showIcon title={importResult} />}
      {canManage && (
        <AgentConfigurationImport
          api={api}
          items={items}
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={(message) => {
            setImportOpen(false);
            setImportResult(message);
            void query.refetch();
          }}
        />
      )}
      {items.length === 0 ? (
        <Empty description="没有可查看的 Agent 定义" />
      ) : (
        <Card>
          <ul className="agent-row-list">
            {items.map(({ definition, revision }) => (
              <li key={definition.id} className="agent-row">
                <div className="agent-row-identity">
                  <strong>{revision?.displayName ?? definition.id}</strong>
                  <Typography.Text type="secondary">{definition.id}</Typography.Text>
                </div>
                <RevisionStatus status={definition.status} />
                <span>{revision ? `版本 ${revision.revision}` : "尚无版本"}</span>
                <span>{availabilityText(definition.availability)}</span>
                <Button type="link" onClick={() => onOpen(definition.id)}>
                  查看版本
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function revisionId() {
  return `agent_revision_${crypto.randomUUID()}`;
}

function AgentConfigurationImport({
  api,
  items,
  open,
  onClose,
  onImported,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly items: AdminAgentDefinitionList["items"];
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onImported: (message: string) => void;
}) {
  const [yaml, setYaml] = useState("");
  const [definitionId, setDefinitionId] = useState("");
  const [validation, setValidation] = useState<{
    valid: boolean;
    errors?: readonly { path: string; code: string; message: string }[];
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 输入变化后递增；只接收仍对应当前输入的校验结果，避免迟到的结果为未校验内容启用导入。
  const inputVersion = useRef(0);
  const selected = items.find((item) => item.definition.id === definitionId)?.definition;
  const changeYaml = (value: string) => {
    inputVersion.current += 1;
    setYaml(value);
    setValidation(undefined);
    setError(undefined);
  };
  async function validate() {
    setBusy(true);
    setError(undefined);
    const version = inputVersion.current;
    try {
      const result = await api.validateAgentConfiguration(
        yaml,
        definitionId || undefined,
        selected?.generation,
      );
      if (version === inputVersion.current) setValidation(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "配置校验失败");
    } finally {
      setBusy(false);
    }
  }
  async function confirmImport() {
    setBusy(true);
    setError(undefined);
    try {
      await api.importAgentConfiguration(yaml, definitionId || undefined, selected?.generation);
      onImported(
        definitionId ? "已追加新的草稿 Revision，未发布。" : "已导入新的 Agent 草稿，未发布。",
      );
      changeYaml("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导入失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      title="导入 Agent YAML 配置"
      width={760}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={busy} onClick={onClose}>
          取消
        </Button>,
        <Button
          key="validate"
          loading={busy}
          disabled={!yaml.trim()}
          onClick={() => void validate()}
        >
          校验配置
        </Button>,
        <Button
          key="import"
          type="primary"
          loading={busy}
          disabled={!validation?.valid}
          onClick={() => void confirmImport()}
        >
          确认导入为草稿
        </Button>,
      ]}
    >
      <Space orientation="vertical" style={{ width: "100%" }}>
        <label className="agent-field">
          <span>导入目标</span>
          <select
            aria-label="导入目标"
            value={definitionId}
            onChange={(event) => {
              inputVersion.current += 1;
              setDefinitionId(event.target.value);
              setValidation(undefined);
            }}
          >
            <option value="">新建 Agent Definition</option>
            {items.map(({ definition, revision }) => (
              <option key={definition.id} value={definition.id}>
                追加到 {revision?.displayName ?? definition.id}（{definition.id}）
              </option>
            ))}
          </select>
        </label>
        <label className="agent-field">
          <span>上传 YAML 文件</span>
          <input
            type="file"
            accept=".yaml,.yml,application/yaml,text/yaml"
            onChange={async (event) => {
              const file = event.currentTarget.files?.[0];
              if (file) changeYaml(await file.text());
            }}
          />
        </label>
        <Input.TextArea
          aria-label="Agent YAML 配置"
          rows={16}
          value={yaml}
          onChange={(event) => changeYaml(event.target.value)}
          placeholder="粘贴 schemaVersion: 1 的 Agent YAML 配置"
        />
        {validation?.valid && <Alert type="success" showIcon title="配置有效，可以导入。" />}
        {validation && !validation.valid && (
          <Alert
            type="error"
            showIcon
            title="配置校验失败"
            description={
              <ul>
                {validation.errors?.map((item) => (
                  <li key={`${item.path}-${item.code}-${item.message}`}>
                    <code>{item.path}</code> · {item.message}
                  </li>
                ))}
              </ul>
            }
          />
        )}
        {error && <Alert type="error" showIcon title={error} />}
      </Space>
    </Modal>
  );
}

function CreateAgent({
  api,
  builtinToolLimit,
  pinnedModelOptions,
  externalToolOptions,
  skillOptions,
  onOpen,
  onBack,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly builtinToolLimit: readonly string[];
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly onOpen: (id: string) => void;
  readonly onBack: () => void;
}) {
  const client = useQueryClient();
  const [id] = useState(() => `agent_${crypto.randomUUID()}`);
  const [firstRevision] = useState(revisionId);
  const create = useMutation({
    gcTime: 0,
    mutationFn: (input: Parameters<typeof api.createAgentDefinition>[0]) =>
      api.createAgentDefinition(input),
  });
  return (
    <div className="agent-page">
      <Typography.Title level={2}>新建 Agent 草稿</Typography.Title>
      <AgentDefinitionEditor
        builtinToolLimit={builtinToolLimit}
        pinnedModelOptions={pinnedModelOptions}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        saving={create.isPending}
        onCancel={onBack}
        onSave={async (content, availability = allTenants, versionNotes) => {
          const result = await create.mutateAsync({
            id,
            revisionId: firstRevision,
            expectedGeneration: 0,
            content,
            ...(versionNotes === undefined ? {} : { versionNotes }),
            availability,
          });
          await client.invalidateQueries({ queryKey: listKey });
          onOpen(result.definition.id);
        }}
      />
    </div>
  );
}

type Work =
  | {
      readonly kind: "edit";
      readonly revisionId: string;
      readonly generation: number;
      readonly newRevisionId: string;
    }
  | { readonly kind: "scope"; readonly definition: AgentDefinitionDto }
  | {
      readonly kind: "revoke";
      readonly revisionId: string;
      readonly revision: number;
      readonly generation: number;
      readonly current: boolean;
    };

function AgentHistory({
  api,
  id,
  canManage,
  builtinToolLimit,
  pinnedModelOptions,
  externalToolOptions,
  skillOptions,
  evaluationRedesignApi,
  onBack,
  onOpenSuite,
  onOpenLaunch,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly id: string;
  readonly canManage: boolean;
  readonly builtinToolLimit: readonly string[];
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract | undefined;
  readonly onBack: () => void;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
}) {
  const client = useQueryClient();
  const history = useAgentHistory(api, id);
  const [work, setWork] = useState<Work>();
  const [selected, setSelected] = useState<string>();
  const [comparison, setComparison] = useState("");
  const [reason, setReason] = useState("");
  const [publishTarget, setPublishTarget] = useState<{ revisionId: string; generation: number }>();
  const [publishWarnings, setPublishWarnings] = useState<
    AdminPublishAgentRevisionWithGatesResult["evaluationGateWarnings"]
  >([]);
  const [evaluationSuiteId, setEvaluationSuiteId] = useState<string>();
  const [minimumPassRate, setMinimumPassRate] = useState(0.8);
  const reasonId = useId();
  const evaluationSuiteFieldId = useId();
  const minimumPassRateFieldId = useId();
  const [notice, setNotice] = useState<string>();
  const [transferError, setTransferError] = useState<string>();
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (write: () => Promise<unknown>) => write(),
  });
  const edit = work?.kind === "edit" && canManage ? work : undefined;
  const activeRevisionId =
    edit?.revisionId ??
    selected ??
    history.data?.definition.currentRevisionId ??
    history.data?.items[0]?.id;
  const active = useAgentRevision(api, id, activeRevisionId);
  const compare = useAgentRevision(
    api,
    id,
    !edit && comparison !== activeRevisionId ? comparison || undefined : undefined,
  );
  const evaluationSuites = useQuery({
    queryKey: ["admin-evaluation-suites", id],
    queryFn: () => api.listEvaluationSuites(id),
    enabled: publishTarget !== undefined && canManage && evaluationRedesignApi === undefined,
    gcTime: 0,
  });

  async function run(write: () => Promise<unknown>, message: string) {
    setNotice(undefined);
    await mutation.mutateAsync(async () => {
      await write();
      setWork(undefined);
      await Promise.all([
        client.invalidateQueries({ queryKey: historyKey(id) }),
        client.invalidateQueries({ queryKey: listKey }),
        client.invalidateQueries({ queryKey: ["admin-agent-revision", id] }),
      ]);
    });
    setNotice(message);
  }

  if (history.isError)
    return (
      <div className="agent-page">
        <Button onClick={onBack}>返回列表</Button>
        <Alert
          type="error"
          showIcon
          title={history.error.message}
          action={<Button onClick={() => void history.refetch()}>重试</Button>}
        />
      </div>
    );
  if (!history.data) return <Spin aria-label="正在读取版本历史" />;
  const { definition, items } = history.data;
  const current = items.find((item) => item.id === definition.currentRevisionId);
  const displayedName = current?.displayName ?? items[0]?.displayName ?? id;
  const busy = mutation.isPending;
  function action(write: () => Promise<unknown>, message: string) {
    void run(write, message).catch(() => undefined);
  }

  return (
    <div className="agent-page">
      <div>
        <Button onClick={onBack}>返回列表</Button>
      </div>
      <div className="agent-page-heading">
        <div>
          <Typography.Title level={2}>{displayedName}</Typography.Title>
          <Typography.Text type="secondary">
            {id} · 第 {definition.generation} 次配置变更
          </Typography.Text>
        </div>
        <Space wrap>
          <RevisionStatus status={definition.status} />
          {canManage && definition.status === "published" && !work && (
            <Button
              disabled={busy}
              onClick={() =>
                action(
                  () =>
                    api.deactivateAgentDefinition(id, {
                      expectedGeneration: definition.generation,
                    }),
                  "已停用。正在执行的 Run 不受停用影响。",
                )
              }
            >
              停用 Agent
            </Button>
          )}
        </Space>
      </div>
      {notice && <Alert type="success" showIcon title={notice} />}
      {publishWarnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setPublishWarnings([])}
          title={`本次发布存在 ${publishWarnings.length} 条仅告警评测门槛未满足`}
          description={
            <ul className="eval-issue-list">
              {publishWarnings.map((warning) => (
                <li key={warning.suiteId}>
                  <code className="eval-mono">{warning.suiteId}</code>（要求 v{warning.suiteVersion}
                  ，门槛 ≥ {formatBpsAsPercent(warning.minimumPassRateBps)}）·{" "}
                  {gateStateInfo[warning.state].label}
                  {warning.passRate !== undefined
                    ? `（实测 ${formatPassRate(warning.passRate)}）`
                    : ""}
                </li>
              ))}
            </ul>
          }
        />
      )}
      {transferError && <Alert type="error" showIcon title={transferError} />}
      {mutation.isError &&
        work?.kind !== "edit" &&
        work?.kind !== "scope" &&
        work?.kind !== "revoke" && (
          <Alert
            type="error"
            showIcon
            title={mutation.error.message}
            action={
              <Button
                onClick={() => {
                  mutation.reset();
                  void history.refetch();
                }}
              >
                刷新版本
              </Button>
            }
          />
        )}
      <Card
        title="可用范围"
        extra={
          canManage &&
          !work && (
            <Button disabled={busy} onClick={() => setWork({ kind: "scope", definition })}>
              设置可用范围
            </Button>
          )
        }
      >
        {work?.kind === "scope" && canManage ? (
          <AvailabilityEditor
            definition={work.definition}
            saving={busy}
            onCancel={() => setWork(undefined)}
            onSave={(availability) =>
              run(
                () =>
                  api.setAgentAvailability(id, {
                    availability,
                    expectedGeneration: work.definition.generation,
                  }),
                "可用范围已更新。",
              )
            }
          />
        ) : (
          <>
            <strong>{availabilityText(definition.availability)}</strong>
            {definition.availability.mode === "selected_tenants" && (
              <ul className="agent-tenant-ids">
                {definition.availability.tenantIds.map((item) => (
                  <li key={item}>
                    <code>{item}</code>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
      {evaluationRedesignApi && !edit && (
        <AgentEvaluationGatesPanel
          key={id}
          api={evaluationRedesignApi}
          definitionId={id}
          draftRevisionId={items.find((item) => item.status === "draft")?.id}
          onOpenSuite={onOpenSuite}
          onOpenLaunch={onOpenLaunch}
        />
      )}
      {edit ? (
        <section className="agent-page" aria-label="草稿编辑器">
          <Typography.Title level={3}>编辑为新草稿</Typography.Title>
          {active.isError ? (
            <Alert
              type="error"
              showIcon
              title={active.error.message}
              action={<Button onClick={() => setWork(undefined)}>返回版本</Button>}
            />
          ) : active.data ? (
            <AgentDefinitionEditor
              key={edit.newRevisionId}
              initial={active.data.content}
              builtinToolLimit={builtinToolLimit}
              pinnedModelOptions={pinnedModelOptions}
              externalToolOptions={externalToolOptions}
              skillOptions={skillOptions}
              saving={busy}
              onCancel={() => setWork(undefined)}
              onSave={(content, _availability, versionNotes) =>
                run(async () => {
                  const result = await api.saveAgentRevision(id, {
                    content,
                    ...(versionNotes === undefined ? {} : { versionNotes }),
                    expectedGeneration: edit.generation,
                    revisionId: edit.newRevisionId,
                  });
                  setSelected(result.id);
                }, "已保存新草稿，当前发布版本未变更。")
              }
            />
          ) : (
            <Spin />
          )}
        </section>
      ) : (
        <>
          <Card title="版本历史">
            <ul className="agent-row-list">
              {items.map((item) => (
                <li key={item.id} className="agent-row">
                  <div className="agent-row-identity">
                    <strong>
                      版本 {item.revision} · {item.displayName}
                    </strong>
                    <Typography.Text type="secondary">
                      {new Date(item.createdAt).toLocaleString()} · {item.createdBy}
                    </Typography.Text>
                    <Typography.Text>{notesSummary(item.versionNotes)}</Typography.Text>
                    <Typography.Text type="secondary">
                      {item.changedSections === undefined
                        ? item.revision === 1
                          ? "初始版本"
                          : "无可比较的上一版本"
                        : item.changedSections.length === 0
                          ? "没有配置变更"
                          : `改动：${item.changedSections.map((section) => sectionLabels[section]).join("、")}`}
                    </Typography.Text>
                  </div>
                  <RevisionStatus status={item.status} />
                  {item.id === definition.currentRevisionId && <Tag>当前版本</Tag>}
                  <Space wrap>
                    <Button
                      type="link"
                      aria-pressed={activeRevisionId === item.id}
                      onClick={() => setSelected(item.id)}
                    >
                      查看版本 {item.revision}
                    </Button>
                    {canManage && !work && definition.status !== "revoked" && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          setWork({
                            kind: "edit",
                            revisionId: item.id,
                            newRevisionId: revisionId(),
                            generation: definition.generation,
                          })
                        }
                      >
                        编辑为新草稿
                      </Button>
                    )}
                    {canManage &&
                      !work &&
                      item.status === "draft" &&
                      definition.status !== "revoked" && (
                        <Button
                          type="primary"
                          disabled={busy}
                          onClick={() => {
                            setEvaluationSuiteId(undefined);
                            setMinimumPassRate(0.8);
                            setPublishTarget({
                              revisionId: item.id,
                              generation: definition.generation,
                            });
                          }}
                        >
                          发布
                        </Button>
                      )}
                    {canManage && !work && item.status === "published" && (
                      <Button
                        danger
                        type="text"
                        disabled={busy}
                        onClick={() => {
                          mutation.reset();
                          setReason("");
                          setWork({
                            kind: "revoke",
                            revisionId: item.id,
                            revision: item.revision,
                            generation: definition.generation,
                            current: item.id === definition.currentRevisionId,
                          });
                        }}
                      >
                        撤销
                      </Button>
                    )}
                  </Space>
                </li>
              ))}
            </ul>
          </Card>
          <Card title={active.data ? `版本 ${active.data.revision} 详情` : "版本详情"}>
            {items.length > 1 && (
              <CompareSelect
                items={items}
                activeId={activeRevisionId}
                comparison={comparison}
                onCompare={setComparison}
              />
            )}
            {active.isError ? (
              <Alert type="error" showIcon title={active.error.message} />
            ) : active.data ? (
              <>
                {canManage && (
                  <Button
                    onClick={() => {
                      void api
                        .exportAgentConfiguration(id, active.data?.id ?? "")
                        .then((yaml) => {
                          const url = URL.createObjectURL(
                            new Blob([yaml], { type: "application/yaml" }),
                          );
                          const anchor = document.createElement("a");
                          anchor.href = url;
                          anchor.download = `${id}-${active.data?.id}.yaml`;
                          anchor.click();
                          URL.revokeObjectURL(url);
                          setTransferError(undefined);
                        })
                        .catch((reason: unknown) =>
                          setTransferError(
                            reason instanceof Error ? reason.message : "导出配置失败",
                          ),
                        );
                    }}
                  >
                    导出此版本 YAML
                  </Button>
                )}
                <section className="agent-content-field" aria-label="版本说明全文">
                  <strong>版本说明</strong>
                  <pre>
                    {active.data.versionNotes?.trim() ? active.data.versionNotes : "未填写版本说明"}
                  </pre>
                </section>
                <RevisionContent
                  revision={active.data}
                  comparison={compare.isSuccess ? compare.data : undefined}
                />
              </>
            ) : (
              <Spin />
            )}
            {compare.isError && <Alert type="error" showIcon title={compare.error.message} />}
            {compare.isFetching && <Spin aria-label="正在读取对比版本" />}
          </Card>
        </>
      )}
      {canManage && work?.kind === "revoke" && (
        <Modal
          open
          title={`确认撤销版本 ${work.revision}？`}
          okText="确认撤销"
          cancelText="取消"
          confirmLoading={busy}
          okButtonProps={{
            danger: true,
            disabled: !reason.trim() || new TextEncoder().encode(reason.trim()).byteLength > 500,
          }}
          onCancel={() => {
            if (!busy) setWork(undefined);
          }}
          onOk={() =>
            action(
              () =>
                api.revokeAgentRevision(id, work.revisionId, {
                  expectedGeneration: work.generation,
                  reason: reason.trim(),
                }),
              "版本已撤销。",
            )
          }
        >
          <p>撤销不可恢复。使用此版本的在途 Run 将在下一个安全点失败关闭，不会自动切换版本。</p>
          {work.current && <p>这是当前版本，撤销后该 Agent 将不再接受新 Run。</p>}
          <label className="agent-field" htmlFor={reasonId}>
            <span>撤销原因（最多 500 字节）</span>
            <Input.TextArea
              id={reasonId}
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {mutation.error && <Alert type="error" showIcon title={mutation.error.message} />}
        </Modal>
      )}
      {canManage && publishTarget && evaluationRedesignApi && (
        <AgentPublishGateModal
          key={publishTarget.revisionId}
          open
          api={evaluationRedesignApi}
          definitionId={id}
          revisionId={publishTarget.revisionId}
          expectedGeneration={publishTarget.generation}
          onClose={() => setPublishTarget(undefined)}
          onOpenSuite={onOpenSuite}
          onOpenLaunch={onOpenLaunch}
          onPublished={async (result) => {
            setPublishTarget(undefined);
            setPublishWarnings(result.evaluationGateWarnings);
            setNotice(
              result.evaluationGateWarnings.length > 0
                ? "版本已发布（存在仅告警评测门槛未满足，详情见下方告警）。"
                : "版本已发布。",
            );
            await Promise.all([
              client.invalidateQueries({ queryKey: historyKey(id) }),
              client.invalidateQueries({ queryKey: listKey }),
              client.invalidateQueries({ queryKey: ["admin-agent-revision", id] }),
              client.invalidateQueries({ queryKey: ["admin-agent-gate-precheck", id] }),
            ]);
          }}
        />
      )}
      {canManage && publishTarget && !evaluationRedesignApi && (
        <Modal
          open
          title="发布版本"
          okText="确认发布"
          cancelText="取消"
          confirmLoading={busy}
          onCancel={() => {
            if (!busy) setPublishTarget(undefined);
          }}
          onOk={() => {
            const target = publishTarget;
            action(
              () =>
                api.publishAgentRevision(id, target.revisionId, {
                  expectedGeneration: target.generation,
                  ...(evaluationSuiteId
                    ? { evaluationGate: { suiteId: evaluationSuiteId, minimumPassRate } }
                    : {}),
                }),
              "版本已发布。",
            );
            setPublishTarget(undefined);
          }}
        >
          <p>可选评测门槛会在发布事务中校验此 Revision 的完整评测结果。</p>
          {evaluationSuites.isLoading ? (
            <Spin aria-label="正在读取评测集" />
          ) : evaluationSuites.isError ? (
            <Alert type="error" showIcon title={evaluationSuites.error.message} />
          ) : (
            <>
              <label className="agent-field" htmlFor={evaluationSuiteFieldId}>
                <span>评测集（留空则不设置门槛）</span>
                <Select
                  id={evaluationSuiteFieldId}
                  allowClear
                  value={evaluationSuiteId}
                  options={(evaluationSuites.data ?? []).map((suite: EvaluationSuite) => ({
                    value: suite.id,
                    label: suite.name,
                  }))}
                  onChange={setEvaluationSuiteId}
                />
              </label>
              {evaluationSuiteId && (
                <label className="agent-field" htmlFor={minimumPassRateFieldId}>
                  <span>最低通过率</span>
                  <InputNumber
                    id={minimumPassRateFieldId}
                    min={0}
                    max={1}
                    step={0.01}
                    value={minimumPassRate}
                    onChange={(value) => setMinimumPassRate(value ?? 0)}
                  />
                </label>
              )}
            </>
          )}
          {mutation.error && <Alert type="error" showIcon title={mutation.error.message} />}
        </Modal>
      )}
    </div>
  );
}

function AvailabilityEditor({
  definition,
  saving,
  onSave,
  onCancel,
}: {
  readonly definition: AgentDefinitionDto;
  readonly saving: boolean;
  readonly onSave: (value: AdminSetAgentAvailability["availability"]) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [mode, setMode] = useState<string>(definition.availability.mode);
  const [text, setText] = useState(
    definition.availability.mode === "selected_tenants"
      ? definition.availability.tenantIds.join("\n")
      : "",
  );
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(undefined);
    try {
      await onSave(parseAvailability(mode, text));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法更新可用范围，请重试。");
    }
  }
  return (
    <form className="agent-form" onSubmit={(event) => void submit(event)}>
      <AvailabilityFields mode={mode} text={text} onMode={setMode} onText={setText} />
      {error && <Alert type="error" showIcon title={error} />}
      <Space>
        <Button type="primary" htmlType="submit" loading={saving}>
          保存可用范围
        </Button>
        <Button onClick={onCancel} disabled={saving}>
          取消
        </Button>
      </Space>
    </form>
  );
}

function useAgentRevision(
  api: AgentDefinitionApiContract,
  id: string,
  revisionId: string | undefined,
) {
  return useQuery({
    queryKey: ["admin-agent-revision", id, revisionId],
    queryFn: () => api.readAgentRevision(id, revisionId ?? ""),
    enabled: revisionId !== undefined,
    gcTime: 0,
    staleTime: 0,
  });
}

function CompareSelect({
  items,
  activeId,
  comparison,
  onCompare,
}: {
  readonly items: AdminAgentRevisionHistory["items"];
  readonly activeId: string | undefined;
  readonly comparison: string;
  readonly onCompare: (id: string) => void;
}) {
  return (
    <label className="agent-field agent-compare-select">
      <span>对比版本</span>
      <select
        value={comparison === activeId ? "" : comparison}
        onChange={(event) => onCompare(event.target.value)}
      >
        <option value="">不比较</option>
        {items
          .filter((item) => item.id !== activeId)
          .map((item) => (
            <option key={item.id} value={item.id}>
              版本 {item.revision} · {agentStatusLabels[item.status]}
            </option>
          ))}
      </select>
    </label>
  );
}

const contentLabels: Record<keyof AgentRevisionContentDto, string> = {
  displayName: "显示名称",
  description: "简介",
  avatarRef: "头像引用",
  welcomeMessage: "欢迎语",
  suggestedQuestions: "建议问题",
  operatorInstructions: "Operator 指令",
  replyLanguage: "回复语言",
  model: "模型",
  tools: "工具",
  skillVersions: "自带 Skill",
  includeTenantSkills: "叠加 Tenant Skill",
  sandboxTemplateId: "Sandbox 模板",
  sandboxIdleAction: "Sandbox 空闲策略",
  memory: "长期记忆",
};

const sectionLabels: Record<AgentRevisionSection, string> = {
  instructions: "指令",
  model: "模型",
  tools: "工具",
  skills: "Skill",
  sandbox: "Sandbox",
  memory: "记忆",
  display: "展示信息",
};

function notesSummary(value: string | undefined): string {
  const notes = value?.trim().replace(/\s+/gu, " ") || "未填写版本说明";
  const characters = Array.from(notes);
  return characters.length > 100 ? `${characters.slice(0, 100).join("")}…` : notes;
}

function contentText(value: AgentRevisionContentDto[keyof AgentRevisionContentDto]): string {
  if (value === undefined || value === "") return "未设置";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "启用" : "不启用";
  return JSON.stringify(value, null, 2);
}

function RevisionContent({
  revision,
  comparison,
}: {
  readonly revision: AgentRevisionDto;
  readonly comparison: AgentRevisionDto | undefined;
}) {
  const fields = comparison
    ? agentRevisionChangedFields(revision.content, comparison.content)
    : (Object.keys(contentLabels) as (keyof AgentRevisionContentDto)[]).filter(
        (field) => revision.content[field] !== undefined,
      );
  if (fields.length === 0) return <Empty description="两个版本的配置没有差异" />;
  return (
    <div className="agent-revision-content">
      {comparison && (
        <Typography.Text type="secondary">
          仅显示与版本 {comparison.revision} 不同的字段。
        </Typography.Text>
      )}
      {fields.map((field) => (
        <section className="agent-content-field" key={field}>
          <strong>{contentLabels[field]}</strong>
          <div className={comparison ? "agent-comparison" : undefined}>
            <div>
              {comparison && <span>版本 {revision.revision}</span>}
              <pre>{contentText(revision.content[field])}</pre>
            </div>
            {comparison && (
              <div>
                <span>版本 {comparison.revision}</span>
                <pre>{contentText(comparison.content[field])}</pre>
              </div>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
