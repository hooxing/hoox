import { adminRuntimeTools } from "./runtime-tool-catalog.js";
import { PageAction, PageActionTarget, PlatformDate } from "./platform-page.js";
import type {
  AdminControlOverviewDto,
  ControlAuditEventDto,
  ModelProviderRevisionDto,
  RuntimeSettingsConfigurationDto,
  RuntimeToolName,
} from "@hoox/protocol";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminControlApi, type AdminControlApiContract } from "./control-api.js";
import { IdentityConfigurationPanel } from "./identity-configuration-panel.js";
import { displayedProviderKey } from "./model-config-helpers.js";
import { ModelConfigWorkspace } from "./model-config-workspace.js";
import {
  AgentMetricsDashboard,
  ControlDataUnavailable,
  OperationsDashboard,
  UserManagementWorkspace,
} from "./operations-console.js";
import { listLocalPiModelCatalogProviders } from "./pi-model-catalog.js";

export type ControlView =
  | "overview"
  | "analytics"
  | "users"
  | "identity"
  | "models"
  | "memory"
  | "settings"
  | "audits";
const defaultControlApi = new AdminControlApi();

const controlHeadings = {
  overview: ["概览驾驶舱", "查看平台用量、当前生效配置与近期变更。"],
  analytics: ["数据运营", "按时间查看账号、对话与运行指标。"],
  users: ["用户管理", "按姓名、邮箱或用户 ID 查找账号。"],
  memory: ["记忆服务", "配置跨对话使用的长期记忆。"],
  settings: ["运行设置", "管理任务并发、工具权限与上下文压缩。"],
  audits: ["操作审计", "查看配置变更的操作人、结果与时间。"],
  identity: ["身份与登录", "管理用户注册与登录方式。"],
} as const;

function number(form: FormData, key: string): number {
  return Number(form.get(key));
}

function value(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}

const auditActionLabels = {
  create_draft: "保存配置",
  probe: "测试连接",
  publish: "使用配置",
  rollback: "恢复配置",
} as const;

function AuditTrail({
  items,
  onOpenAll,
}: {
  readonly items: readonly ControlAuditEventDto[];
  readonly onOpenAll?: (() => void) | undefined;
}) {
  return (
    <section className="admin-card platform-audit" aria-label="配置审计">
      <div className="admin-card-head">
        <div>
          <h2>{onOpenAll ? "近期配置变更" : "配置变更记录"}</h2>
        </div>
        <div className="panel-heading-actions">
          {onOpenAll !== undefined && (
            <button type="button" className="quiet-button" onClick={onOpenAll}>
              查看全部操作审计 →
            </button>
          )}
          <span className="count">{items.length.toLocaleString("zh-CN")}</span>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="empty-state">尚无配置变更记录。</p>
      ) : (
        <div className="audit-list">
          {items.map((item) => (
            <article key={item.auditId}>
              <span className="audit-change">
                <strong>
                  {auditActionLabels[item.action]} · {displayedProviderKey(item.objectKey)}
                </strong>
                {item.reason && <small>{item.reason}</small>}
              </span>
              <span>{item.actorUserId}</span>
              <span className={`audit-outcome ${item.outcome}`}>
                {item.outcome === "succeeded" ? "成功" : "失败"}
              </span>
              <PlatformDate value={item.createdAt} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Overview({
  value: overview,
  onNavigate,
}: {
  readonly value: AdminControlOverviewDto;
  readonly onNavigate?: ((path: string) => void) | undefined;
}) {
  const stats = overview.statistics;
  const cards = [
    ["累计用户", stats.users.total],
    ["累计对话", stats.conversations.total],
    ["24 小时成功运行", stats.runs.succeeded24h],
    ["24 小时失败运行", stats.runs.failed24h],
  ] as const;
  const activeModelText =
    overview.activeModel === undefined
      ? "由部署配置管理"
      : `${overview.activeModel.configuration.displayName} / ${overview.activeModel.configuration.defaultModelId}`;
  const activeMemoryText =
    overview.activeMemory === undefined && overview.activeModel === undefined
      ? "由部署配置管理"
      : overview.activeMemory?.configuration.enabled
        ? overview.activeMemory.configuration.displayName
        : "未启用";
  const activeSandboxText =
    stats.sandboxes.active > 0
      ? `${stats.sandboxes.active.toLocaleString("zh-CN")} 个活跃实例`
      : "管理路由策略";

  return (
    <>
      <section className="statistics-grid platform-statistics" aria-label="运行统计">
        {cards.map(([label, count]) => (
          <article key={label}>
            <span>{label}</span>
            <strong>{count.toLocaleString("zh-CN")}</strong>
          </article>
        ))}
      </section>
      <section className="control-panel overview-ops-bar" aria-label="当前生效配置">
        <h2>当前生效配置</h2>
        <div className="overview-ops-stack">
          <button
            type="button"
            className="overview-stack-chip"
            onClick={() => onNavigate?.("/models")}
          >
            <span>默认模型：</span>
            <strong>{activeModelText}</strong>
            <span className="overview-chip-arrow" aria-hidden="true">
              →
            </span>
          </button>
          <button
            type="button"
            className="overview-stack-chip"
            onClick={() => onNavigate?.("/memory")}
          >
            <span>记忆服务：</span>
            <strong>{activeMemoryText}</strong>
            <span className="overview-chip-arrow" aria-hidden="true">
              →
            </span>
          </button>
          <button
            type="button"
            className="overview-stack-chip"
            onClick={() => onNavigate?.("/sandboxes")}
          >
            <span>沙箱服务：</span>
            <strong>{activeSandboxText}</strong>
            <span className="overview-chip-arrow" aria-hidden="true">
              →
            </span>
          </button>
        </div>
      </section>
    </>
  );
}

function deploymentState(
  settings: AdminControlOverviewDto["deploymentSettings"],
  key: string,
): "configured" | "missing" | "unknown" {
  const setting = settings.find((candidate) => candidate.key === key);
  return setting === undefined ? "unknown" : setting.configured ? "configured" : "missing";
}

function MemoryProviderWorkspace({
  onSave,
  busy,
  deploymentSettings,
  activeMemory,
  available,
}: {
  readonly onSave: (form: FormData) => Promise<void>;
  readonly busy: boolean;
  readonly deploymentSettings: AdminControlOverviewDto["deploymentSettings"];
  readonly activeMemory: AdminControlOverviewDto["activeMemory"];
  readonly available: boolean;
}) {
  const [validationError, setValidationError] = useState("");
  const configuration = activeMemory?.configuration;
  const enabled = configuration?.enabled ?? false;
  const ready =
    configuration?.apiSecretRef === "managed:memory-api" ||
    ["MEM0_API_KEY", "MEM0_SCOPE_HMAC_KEY"].every(
      (key) => deploymentState(deploymentSettings, key) === "configured",
    );
  return (
    <div className="memory-provider-workspace">
      <section className="memory-provider-hero">
        <div>
          <h2 className="admin-section-title">长期记忆</h2>
          <p>让后续对话记住用户的长期偏好。保存后对新任务生效。</p>
        </div>
        <span className={`memory-active-state ${enabled ? "active" : "inactive"}`}>
          {!available ? "状态未知" : enabled ? "已开启" : "已关闭"}
        </span>
      </section>
      <form
        key={activeMemory?.revision ?? "initial"}
        id="memory-settings-form"
        className="control-form memory-control-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!available || busy) return;
          const form = new FormData(event.currentTarget);
          if (form.get("enabled") === "on" && !ready && !value(form, "apiKey")) {
            setValidationError("请输入 Mem0 API Key 后再开启长期记忆。");
            return;
          }
          setValidationError("");
          void onSave(form);
        }}
      >
        <fieldset
          className="control-form wide memory-configuration-fields"
          disabled={busy || !available}
        >
          <label className="checkbox wide">
            <input name="enabled" type="checkbox" defaultChecked={enabled} />
            开启长期记忆
          </label>
          <p className="wide boundary-note">
            {ready
              ? "密钥已配置，留空保留现有密钥。"
              : "填入 Mem0 API Key 后即可开启，无需修改配置文件或重启服务。"}
          </p>
          <label className="wide">
            Mem0 API Key
            <input
              name="apiKey"
              type="password"
              autoComplete="new-password"
              maxLength={8192}
              onChange={() => setValidationError("")}
              placeholder={ready ? "留空保留现有密钥" : "输入 Mem0 API Key"}
            />
            <small>密钥加密保存，保存后不再显示。</small>
          </label>
          {validationError && (
            <p role="alert" className="wide">
              {validationError}
            </p>
          )}
          <details className="wide memory-connection-settings">
            <summary>服务连接设置</summary>
            <div className="control-form">
              <label>
                显示名称
                <input
                  name="displayName"
                  required
                  defaultValue={configuration?.displayName ?? "Mem0 Platform"}
                />
              </label>
              <label className="wide">
                服务地址
                <input
                  name="baseUrl"
                  required
                  type="url"
                  defaultValue={configuration?.baseUrl ?? "https://api.mem0.ai/"}
                />
              </label>
              <label>
                请求超时（毫秒）
                <input
                  name="requestTimeoutMs"
                  type="number"
                  min="100"
                  max="120000"
                  required
                  defaultValue={configuration?.requestTimeoutMs ?? 10000}
                />
              </label>
            </div>
          </details>
          <PageAction>
            <button
              form="memory-settings-form"
              type="submit"
              className="primary-button"
              disabled={busy || !available}
            >
              {busy ? "正在保存…" : "保存并生效"}
            </button>
          </PageAction>
        </fieldset>
      </form>
    </div>
  );
}

const runtimeSettingFields = [
  ["workerMaxConcurrentRuns", "每个执行节点同时运行的任务数", 1, 100, 20],
  ["userMaxConcurrentRunsPerTenant", "每位用户同时运行的任务数", 1, 100, 2],
  ["compactionSoftLimitPercent", "开始压缩的上下文占比（%）", 50, 95, 80],
  ["compactionTargetPercent", "压缩后的目标占比（%）", 20, 90, 55],
  ["compactionRecentUserTokens", "保留的近期用户内容（Token）", 1, 1000000, 4096],
  ["compactionMaxOutputTokens", "压缩摘要最大长度（Token）", 128, 1000000, 4096],
  ["compactionTimeoutMs", "压缩请求超时（毫秒）", 1000, 600000, 60000],
] as const;

const runtimeToolGroups = [...new Set(adminRuntimeTools.map((tool) => tool.group))];

function RuntimeToolSelection({
  enabledTools,
}: {
  readonly enabledTools: readonly RuntimeToolName[] | undefined;
}) {
  // 表单按配置 revision 重挂载；保存失败不会重置尚未保存的勾选。
  const [selected, setSelected] = useState(
    () => new Set(enabledTools ?? adminRuntimeTools.map((tool) => tool.name)),
  );
  return (
    <section className="runtime-tool-selection" aria-labelledby="runtime-tools-heading">
      <div className="runtime-tool-heading">
        <h3 id="runtime-tools-heading">可用工具</h3>
        <div className="runtime-tool-actions">
          <button
            type="button"
            className="quiet-button"
            onClick={() => setSelected(new Set(adminRuntimeTools.map((tool) => tool.name)))}
          >
            全选
          </button>
          <button type="button" className="quiet-button" onClick={() => setSelected(new Set())}>
            全部关闭
          </button>
        </div>
      </div>
      <p id="runtime-tools-description" className="runtime-tool-description">
        正常模式与 PTC
        模式共用此工具名单。每个任务在首次执行时确定可用工具，后续执行或恢复时沿用同一名单。run_code
        与 collapse_process_for_final_answer 属于框架机制，不参与勾选。
      </p>
      <p className="runtime-tool-description">
        工具选择不能替代沙箱隔离：exec_command 仍可操作文件，关闭 read 不代表禁止读取文件系统。
      </p>
      <div className="runtime-tool-groups" aria-describedby="runtime-tools-description">
        {runtimeToolGroups.map((group) => (
          <fieldset key={group} className="runtime-tool-group">
            <legend>{group}</legend>
            <div className="runtime-tool-options">
              {adminRuntimeTools
                .filter((tool) => tool.group === group)
                .map((tool) => (
                  <label key={tool.name} className="runtime-tool-option">
                    <input
                      type="checkbox"
                      name="enabledTools"
                      value={tool.name}
                      checked={selected.has(tool.name)}
                      aria-describedby={`runtime-tool-description-${tool.name}`}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setSelected((previous) => {
                          const next = new Set(previous);
                          if (checked) next.add(tool.name);
                          else next.delete(tool.name);
                          return next;
                        });
                      }}
                    />
                    <span className="runtime-tool-content">
                      <span className="runtime-tool-name">
                        <strong>{tool.label}</strong>
                        <code>{tool.name}</code>
                      </span>
                      <small id={`runtime-tool-description-${tool.name}`}>{tool.description}</small>
                    </span>
                  </label>
                ))}
            </div>
          </fieldset>
        ))}
      </div>
    </section>
  );
}

function RuntimeSettingsWorkspace({
  overview,
  models,
  busy,
  onSave,
}: {
  readonly models: readonly ModelProviderRevisionDto[];
  readonly overview: AdminControlOverviewDto | undefined;
  readonly busy: boolean;
  readonly onSave: (form: FormData) => Promise<void>;
}) {
  const configuration = overview?.activeRuntimeSettings?.configuration;
  const selectedTitle = configuration?.titleGeneration;
  const titleProviders = models.filter(
    (item) =>
      item.configuration.credentialConfigured &&
      (!models.some(
        (candidate) =>
          candidate.configuration.providerKey === item.configuration.providerKey &&
          candidate.revision > item.revision,
      ) ||
        (selectedTitle?.enabled &&
          selectedTitle.providerKey === item.configuration.providerKey &&
          selectedTitle.providerRevision === item.revision)),
  );

  return (
    <section className="control-panel">
      <h2 className="admin-section-title">任务执行</h2>
      <p>
        保存后无需重启。并发上限影响新任务领取，上下文压缩设置对新任务生效，正在执行的任务继续完成。
      </p>
      {overview !== undefined && configuration === undefined && (
        <p>尚未保存后台设置，下面为推荐默认值；保存前继续使用部署默认值。</p>
      )}
      <form
        key={overview?.activeRuntimeSettings?.revision ?? "defaults"}
        id="runtime-settings-form"
        className="control-form runtime-settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(new FormData(event.currentTarget));
        }}
      >
        <input type="hidden" name="expectedGeneration" value={overview?.generation ?? 0} />
        <fieldset disabled={busy || overview === undefined}>
          <label htmlFor="runtime-tool-calling-mode">工具调用模式</label>
          <select
            id="runtime-tool-calling-mode"
            name="toolCallingMode"
            aria-describedby="runtime-tool-calling-mode-description"
            defaultValue={configuration?.toolCallingMode ?? "native"}
          >
            <option value="native">正常模式</option>
            <option value="ptc">PTC 模式（实验）</option>
          </select>
          <p id="runtime-tool-calling-mode-description">
            任务首次开始执行时确定工具调用模式，后续执行和恢复均沿用原模式。
          </p>

          <div className="form-grid">
            {runtimeSettingFields.slice(0, 2).map(([name, label, min, max, fallback]) => (
              <label key={name}>
                {label}
                <input
                  name={name}
                  type="number"
                  min={min}
                  max={max}
                  required
                  defaultValue={configuration?.[name] ?? fallback}
                />
              </label>
            ))}
          </div>
          <label htmlFor="runtime-title-model">会话标题模型</label>
          <select
            key={
              selectedTitle?.enabled !== true ||
              titleProviders.some(
                (item) =>
                  item.configuration.providerKey === selectedTitle.providerKey &&
                  item.revision === selectedTitle.providerRevision &&
                  item.configuration.models.some(
                    (model) =>
                      model.id === selectedTitle.modelId && model.enabled && model.maxTokens >= 32,
                  ),
              )
                ? "loaded"
                : "pending"
            }
            id="runtime-title-model"
            name="titleGeneration"
            defaultValue={
              configuration?.titleGeneration === undefined
                ? "deployment"
                : configuration.titleGeneration.enabled
                  ? JSON.stringify(configuration.titleGeneration)
                  : "disabled"
            }
          >
            <option value="deployment">暂不配置（如有部署配置则沿用）</option>
            <option value="disabled">关闭自动标题，使用默认标题</option>
            {titleProviders.map((item) => {
              const selectable = item.configuration.models.filter(
                (model) => model.enabled && model.maxTokens >= 32,
              );
              if (selectable.length === 0) return null;
              return (
                <optgroup
                  key={`${item.configuration.providerKey}:${item.revision}`}
                  label={item.configuration.displayName}
                >
                  {selectable.map((model) => (
                    <option
                      key={`${item.configuration.providerKey}:${item.revision}:${model.id}`}
                      value={JSON.stringify({
                        enabled: true,
                        providerKey: item.configuration.providerKey,
                        providerRevision: item.revision,
                        modelId: model.id,
                      })}
                    >
                      {item.configuration.displayName} · {model.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <p>
            复用已保存的供应商密钥，可选择低成本模型。配置仅发送首条输入和附件名称；后续供应商更新后可重新选择。
          </p>
          <details>
            <summary>工具权限</summary>
            <RuntimeToolSelection enabledTools={configuration?.enabledTools} />
          </details>
          <details>
            <summary>上下文压缩设置</summary>
            <label className="runtime-tool-option">
              <input
                type="checkbox"
                name="compactionEnabled"
                defaultChecked={configuration?.compactionEnabled ?? true}
              />
              开启自动上下文压缩（部署需允许此能力）
            </label>
            <div className="form-grid">
              {runtimeSettingFields.slice(2).map(([name, label, min, max, fallback]) => (
                <label key={name}>
                  {label}
                  <input
                    name={name}
                    type="number"
                    min={min}
                    max={max}
                    required
                    defaultValue={configuration?.[name] ?? fallback}
                  />
                </label>
              ))}
            </div>
          </details>
          <PageAction>
            <button
              type="submit"
              form="runtime-settings-form"
              className="primary-button"
              disabled={busy || overview === undefined}
            >
              {busy ? "正在保存…" : "保存并生效"}
            </button>
          </PageAction>
        </fieldset>
      </form>
    </section>
  );
}

const localPiModelCatalogProviders = listLocalPiModelCatalogProviders();
const emptyModelProviders: readonly ModelProviderRevisionDto[] = [];

const controlQueryKeys = {
  overview: ["admin-control", "overview"] as const,
  modelProviders: ["admin-control", "model-providers"] as const,
  audits: (limit?: number) =>
    limit === undefined
      ? (["admin-control", "audits"] as const)
      : (["admin-control", "audits", limit] as const),
  modelCatalogProviders: ["admin-control", "model-catalog-providers"] as const,
  users: (query?: string) =>
    query === undefined
      ? (["admin-control", "users"] as const)
      : (["admin-control", "users", query] as const),
  identity: ["admin-control", "identity"] as const,
};

export function AdminControlConsole(props: {
  readonly view: ControlView;
  readonly api?: AdminControlApiContract;
  readonly onNavigate?: ((path: string) => void) | undefined;
}) {
  // 按 view 隔离挂载边界：同级路由切换时重建 useQuery observer，使过期或曾失败的共享查询按
  // refetchOnMount 语义自动重拉（fresh 缓存仍零请求复用），并自然清空视图级临时错误态。
  return <AdminControlConsoleView key={props.view} {...props} />;
}

function AdminControlConsoleView({
  view,
  api = defaultControlApi,
  onNavigate,
}: {
  readonly view: ControlView;
  readonly api?: AdminControlApiContract;
  readonly onNavigate?: ((path: string) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const [userQuery, setUserQuery] = useState("");
  const [operationError, setOperationError] = useState<string>();
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string>();
  const [busy, setBusy] = useState(false);

  const needsOverview =
    view === "overview" ||
    view === "analytics" ||
    view === "settings" ||
    view === "models" ||
    view === "memory";
  const needsModelProviders = view === "models" || view === "settings";
  const needsAudits = view === "overview" || view === "audits";
  const auditLimit = view === "overview" ? 50 : 100;
  const needsCatalogProviders = view === "models";
  const needsUsers = view === "users";
  const needsIdentity = view === "identity";

  const overviewQuery = useQuery({
    queryKey: controlQueryKeys.overview,
    queryFn: () => api.overview(),
    enabled: needsOverview,
  });
  const modelProvidersQuery = useQuery({
    queryKey: controlQueryKeys.modelProviders,
    queryFn: () => api.listModelProviders(),
    enabled: needsModelProviders,
  });
  const auditsQuery = useQuery({
    queryKey: controlQueryKeys.audits(auditLimit),
    queryFn: () => api.listAudits(auditLimit),
    enabled: needsAudits,
  });
  const catalogProvidersQuery = useQuery({
    queryKey: controlQueryKeys.modelCatalogProviders,
    queryFn: () => api.listPiModelCatalogProviders(),
    enabled: needsCatalogProviders,
  });
  const usersQuery = useQuery({
    queryKey: controlQueryKeys.users(userQuery),
    queryFn: () =>
      api.listUsers({
        ...(userQuery.length === 0 ? {} : { query: userQuery }),
        limit: 100,
      }),
    enabled: needsUsers,
    // 搜索条件变更期间保留当前列表，避免退回空态占位文案。
    placeholderData: keepPreviousData,
  });
  const identityQuery = useQuery({
    queryKey: controlQueryKeys.identity,
    queryFn: () => api.getIdentityConfiguration(),
    enabled: needsIdentity,
  });

  const overview = overviewQuery.data;
  const items = modelProvidersQuery.data ?? emptyModelProviders;
  const auditTrail =
    auditsQuery.data === undefined ? (
      <p role="status" className="admin-card">
        {auditsQuery.isError ? "暂时无法读取操作记录，请刷新重试。" : "正在读取操作记录…"}
      </p>
    ) : (
      <AuditTrail
        items={auditsQuery.data}
        {...(view === "overview" && onNavigate ? { onOpenAll: () => onNavigate("/audits") } : {})}
      />
    );
  const catalogProviders = catalogProvidersQuery.data ?? localPiModelCatalogProviders;
  const users = usersQuery.data;
  const identity = identityQuery.data;

  const activeQueryErrorEntry =
    needsOverview && overviewQuery.isError
      ? {
          key: `${view}:overview:${overviewQuery.errorUpdatedAt}:${overviewQuery.errorUpdateCount}`,
          error: overviewQuery.error,
        }
      : needsModelProviders && modelProvidersQuery.isError
        ? {
            key: `${view}:model-providers:${modelProvidersQuery.errorUpdatedAt}:${modelProvidersQuery.errorUpdateCount}`,
            error: modelProvidersQuery.error,
          }
        : needsAudits && auditsQuery.isError
          ? {
              key: `${view}:audits:${auditLimit}:${auditsQuery.errorUpdatedAt}:${auditsQuery.errorUpdateCount}`,
              error: auditsQuery.error,
            }
          : needsCatalogProviders && catalogProvidersQuery.isError
            ? {
                key: `${view}:catalog:${catalogProvidersQuery.errorUpdatedAt}:${catalogProvidersQuery.errorUpdateCount}`,
                error: catalogProvidersQuery.error,
              }
            : needsUsers && usersQuery.isError
              ? {
                  key: `${view}:users:${userQuery}:${usersQuery.errorUpdatedAt}:${usersQuery.errorUpdateCount}`,
                  error: usersQuery.error,
                }
              : needsIdentity && identityQuery.isError
                ? {
                    key: `${view}:identity:${identityQuery.errorUpdatedAt}:${identityQuery.errorUpdateCount}`,
                    error: identityQuery.error,
                  }
                : undefined;

  const visibleQueryError =
    activeQueryErrorEntry !== undefined && dismissedErrorKey !== activeQueryErrorEntry.key
      ? adminErrorMessage(activeQueryErrorEntry.error)
      : undefined;
  const error = operationError ?? visibleQueryError;

  const refresh = async (): Promise<{
    readonly overview?: AdminControlOverviewDto;
    readonly modelProviders?: readonly ModelProviderRevisionDto[];
  }> => {
    setOperationError(undefined);
    setDismissedErrorKey(undefined);
    const overviewPromise = needsOverview ? overviewQuery.refetch() : undefined;
    const modelProvidersPromise = needsModelProviders ? modelProvidersQuery.refetch() : undefined;
    const refetches: Promise<unknown>[] = [];
    if (overviewPromise !== undefined) refetches.push(overviewPromise);
    if (modelProvidersPromise !== undefined) refetches.push(modelProvidersPromise);
    if (needsAudits) refetches.push(auditsQuery.refetch());
    if (needsCatalogProviders) refetches.push(catalogProvidersQuery.refetch());
    if (needsUsers) refetches.push(usersQuery.refetch());
    if (needsIdentity) refetches.push(identityQuery.refetch());
    await Promise.all(refetches);
    const nextOverview = overviewPromise === undefined ? undefined : (await overviewPromise).data;
    const nextModelProviders =
      modelProvidersPromise === undefined ? undefined : (await modelProvidersPromise).data;
    return {
      ...(nextOverview === undefined ? {} : { overview: nextOverview }),
      ...(nextModelProviders === undefined ? {} : { modelProviders: nextModelProviders }),
    };
  };

  const invalidateModelQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: controlQueryKeys.overview }),
      queryClient.invalidateQueries({ queryKey: controlQueryKeys.modelProviders }),
      queryClient.invalidateQueries({ queryKey: controlQueryKeys.audits() }),
    ]);
  };

  const performOperation = async (
    work: () => Promise<unknown>,
    invalidateQueryKeys: readonly (readonly unknown[])[],
    invalidateOnErrorQueryKeys: readonly (readonly unknown[])[] = [],
  ): Promise<boolean> => {
    setBusy(true);
    try {
      await work();
      setOperationError(undefined);
      setDismissedErrorKey(undefined);
      // 仅失效受影响查询：当前激活视图刷新一次，未激活视图仅标脏待切换时按需重拉。
      await Promise.all(
        invalidateQueryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      return true;
    } catch (reason) {
      // 失败时保留输入与原并发检查值；用户显式刷新后才能基于新配置继续编辑。
      setOperationError(adminErrorMessage(reason));
      if (invalidateOnErrorQueryKeys.length > 0) {
        await Promise.all(
          invalidateOnErrorQueryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        );
      }
      return false;
    } finally {
      setBusy(false);
    }
  };
  const operation = async (
    work: () => Promise<unknown>,
    invalidateQueryKeys: readonly (readonly unknown[])[],
  ): Promise<void> => {
    await performOperation(work, invalidateQueryKeys);
  };

  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  return (
    <PageActionTarget.Provider value={headerActions}>
      <main
        className={
          view === "models"
            ? "admin-shell control-shell is-models-view"
            : "platform-workspace admin-page"
        }
      >
        {view !== "models" && (
          <header className="admin-page-head control-topbar">
            <div>
              <h1>{controlHeadings[view][0]}</h1>
              <p className="admin-head-meta">{controlHeadings[view][1]}</p>
            </div>
            <div className="admin-head-actions">
              <button
                type="button"
                className="quiet-button refresh-button"
                onClick={() => void refresh()}
              >
                刷新
              </button>
              <div ref={setHeaderActions} />
            </div>
          </header>
        )}
        {view !== "models" && error !== undefined && (
          <div className="error-banner" role="alert">
            <span>
              <strong>操作未完成</strong>
              {error}
            </span>
            <button
              type="button"
              className="quiet-button"
              onClick={() => {
                setOperationError(undefined);
                if (activeQueryErrorEntry !== undefined) {
                  setDismissedErrorKey(activeQueryErrorEntry.key);
                }
              }}
            >
              关闭
            </button>
          </div>
        )}
        {view === "overview" ? (
          overview === undefined ? (
            overviewQuery.isError ? (
              <ControlDataUnavailable
                title="运营数据暂不可用"
                description="无法读取用户、对话和运行统计。"
                onRetry={() => void refresh()}
              />
            ) : (
              <p className="empty-state large">正在读取概览…</p>
            )
          ) : (
            <>
              <Overview value={overview} onNavigate={onNavigate} />
              {auditTrail}
            </>
          )
        ) : view === "analytics" ? (
          overview === undefined ? (
            overviewQuery.isError ? (
              <ControlDataUnavailable
                title="真实统计暂不可用"
                description="请检查服务连接后刷新页面。"
              />
            ) : (
              <p className="empty-state large">正在加载运营数据…</p>
            )
          ) : (
            <>
              <OperationsDashboard value={overview} />
              <AgentMetricsDashboard api={api} />
            </>
          )
        ) : view === "users" ? (
          <UserManagementWorkspace
            value={users}
            loading={usersQuery.isPending}
            query={userQuery}
            busy={busy}
            onSearch={setUserQuery}
            onStatusChange={(userId, status) =>
              performOperation(
                () => api.updateUserStatus(userId, { status }),
                [controlQueryKeys.users(), controlQueryKeys.overview, controlQueryKeys.audits()],
              )
            }
          />
        ) : view === "identity" ? (
          <IdentityConfigurationPanel
            {...(identity === undefined ? {} : { value: identity })}
            busy={busy}
            onSave={(input) =>
              operation(
                () => api.updateIdentityConfiguration(input),
                [controlQueryKeys.identity, controlQueryKeys.audits()],
              )
            }
          />
        ) : view === "audits" ? (
          <div className="audit-workspace">{auditTrail}</div>
        ) : view === "settings" ? (
          <RuntimeSettingsWorkspace
            overview={overview}
            models={items}
            busy={busy}
            onSave={(form) =>
              operation(
                () =>
                  api.saveRuntimeSettingsConfiguration({
                    toolCallingMode: form.get("toolCallingMode") === "ptc" ? "ptc" : "native",
                    compactionEnabled: form.has("compactionEnabled"),
                    ...(value(form, "titleGeneration") === "deployment"
                      ? {}
                      : {
                          titleGeneration:
                            value(form, "titleGeneration") === "disabled"
                              ? { enabled: false as const }
                              : (JSON.parse(value(form, "titleGeneration")) as NonNullable<
                                  RuntimeSettingsConfigurationDto["titleGeneration"]
                                >),
                        }),
                    enabledTools: form.getAll("enabledTools") as RuntimeToolName[],
                    workerMaxConcurrentRuns: number(form, "workerMaxConcurrentRuns"),
                    userMaxConcurrentRunsPerTenant: number(form, "userMaxConcurrentRunsPerTenant"),
                    compactionSoftLimitPercent: number(form, "compactionSoftLimitPercent"),
                    compactionTargetPercent: number(form, "compactionTargetPercent"),
                    compactionRecentUserTokens: number(form, "compactionRecentUserTokens"),
                    compactionMaxOutputTokens: number(form, "compactionMaxOutputTokens"),
                    compactionTimeoutMs: number(form, "compactionTimeoutMs"),
                    expectedGeneration: number(form, "expectedGeneration"),
                  }),
                [controlQueryKeys.overview, controlQueryKeys.audits()],
              )
            }
          />
        ) : view === "models" ? (
          <ModelConfigWorkspace
            api={api}
            catalogProviders={catalogProviders}
            {...(overview === undefined ? {} : { overview })}
            controlUnavailable={overview === undefined && overviewQuery.isError}
            revisions={items}
            revisionsLoaded={modelProvidersQuery.isSuccess || modelProvidersQuery.isError}
            {...(visibleQueryError === undefined ? {} : { queryError: visibleQueryError })}
            onDismissQueryError={() => {
              if (activeQueryErrorEntry !== undefined) {
                setDismissedErrorKey(activeQueryErrorEntry.key);
              }
            }}
            onRefresh={refresh}
            onSaveProvider={async (input, options) => {
              const saved = await api.saveModelConfiguration(input);
              let restoreDefaultError: string | undefined;
              if (options?.preserveActive !== undefined) {
                try {
                  await api.publish(
                    "model-providers",
                    options.preserveActive.configuration.providerKey,
                    options.preserveActive.revision,
                    { expectedVersionToken: options.preserveActive.versionToken },
                  );
                } catch (reason) {
                  restoreDefaultError = adminErrorMessage(reason);
                }
              }
              await invalidateModelQueries();
              return restoreDefaultError === undefined
                ? { revision: saved }
                : { revision: saved, restoreDefaultError };
            }}
            onProbeProvider={async (revision) => {
              try {
                const probed = (await api.probe(
                  "model-providers",
                  revision.configuration.providerKey,
                  revision.revision,
                  { expectedVersionToken: revision.versionToken },
                )) as ModelProviderRevisionDto;
                await invalidateModelQueries();
                return probed;
              } catch (reason) {
                // 探测失败也会在服务端写入 failed 状态并递增 versionToken，刷新列表与概览以免后续重试冲突。
                await invalidateModelQueries();
                throw reason;
              }
            }}
            onActivateProvider={async (revision) => {
              const published = (await api.publish(
                "model-providers",
                revision.configuration.providerKey,
                revision.revision,
                { expectedVersionToken: revision.versionToken },
              )) as ModelProviderRevisionDto;
              await invalidateModelQueries();
              return published;
            }}
          />
        ) : (
          <section className="control-panel">
            <MemoryProviderWorkspace
              busy={busy}
              deploymentSettings={overview?.deploymentSettings ?? []}
              activeMemory={overview?.activeMemory}
              available={overview !== undefined}
              onSave={(form) =>
                operation(
                  () =>
                    api.saveMemoryConfiguration({
                      expectedGeneration: overview?.generation ?? 0,
                      providerKey: overview?.activeMemory?.configuration.providerKey ?? "mem0",
                      displayName: value(form, "displayName"),
                      providerKind: "mem0",
                      baseUrl: value(form, "baseUrl"),
                      apiSecretRef:
                        value(form, "apiKey") ||
                        overview?.activeMemory?.configuration.apiSecretRef === "managed:memory-api"
                          ? "managed:memory-api"
                          : "deployment:memory-api",
                      scopeSecretRef:
                        value(form, "apiKey") ||
                        overview?.activeMemory?.configuration.apiSecretRef === "managed:memory-api"
                          ? "platform:memory-scope"
                          : "deployment:memory-scope",
                      ...(value(form, "apiKey")
                        ? { apiKey: value(form, "apiKey") }
                        : overview?.activeMemory?.configuration.apiSecretRef ===
                            "managed:memory-api"
                          ? { reuseCredentialFromRevision: overview.activeMemory.revision }
                          : {}),
                      requestTimeoutMs: number(form, "requestTimeoutMs"),
                      enabled: form.get("enabled") === "on",
                    }),
                  [controlQueryKeys.overview, controlQueryKeys.audits()],
                )
              }
            />
          </section>
        )}
      </main>
    </PageActionTarget.Provider>
  );
}
