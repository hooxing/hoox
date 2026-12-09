import { WorkspacePageHead } from "./workspace-page-head.js";
import { ExportOutlined } from "@ant-design/icons";
import type {
  AdminAgentDefinitionList,
  AdminControlOverviewDto,
  EvaluationSuiteSummary,
} from "@hoox/protocol";
import { Button, Spin, Tag } from "antd";
import { useEffect, useState } from "react";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { formatCalendarDate, formatTimestamp } from "./format-time.js";
import { USER_APP_FALLBACK_AGENT_ID, type UserAppSettingsDto } from "./user-app-api.js";

const BUILTIN_AGENT_ID = USER_APP_FALLBACK_AGENT_ID;

interface StartPageData {
  readonly attempt: number;
  readonly overview?: AdminControlOverviewDto | undefined;
  readonly agents?: AdminAgentDefinitionList | undefined;
  readonly suites?: readonly EvaluationSuiteSummary[] | undefined;
  readonly userApp?: UserAppSettingsDto | undefined;
}

export function AdminStartPage({
  controlApi,
  agentApi,
  evaluationApi,
  publicationAccess,
  userAppSettings,
  onNavigate,
}: {
  readonly controlApi: AdminControlApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly publicationAccess: boolean;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onNavigate: (path: string) => void;
}) {
  const [data, setData] = useState<StartPageData>();
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setData(undefined);
    const overviewTask =
      typeof controlApi.overview === "function"
        ? controlApi.overview().catch(() => undefined)
        : Promise.resolve(undefined);
    const agentsTask =
      typeof agentApi.listAgentDefinitions === "function"
        ? agentApi.listAgentDefinitions().catch(() => undefined)
        : Promise.resolve(undefined);
    const suitesTask =
      typeof evaluationApi.listSuites === "function"
        ? evaluationApi
            .listSuites({ limit: 50 })
            .then((result) => result.items)
            .catch(() => undefined)
        : Promise.resolve(undefined);
    const userAppTask =
      userAppSettings !== undefined
        ? Promise.resolve(userAppSettings)
        : typeof controlApi.getUserAppSettings === "function"
          ? controlApi.getUserAppSettings().catch(() => undefined)
          : Promise.resolve(undefined);

    void Promise.all([overviewTask, agentsTask, suitesTask, userAppTask]).then(
      ([overview, agents, suites, userApp]) => {
        if (!active) return;
        setData({ attempt: loadAttempt, overview, agents, suites, userApp });
      },
    );
    return () => {
      active = false;
    };
  }, [agentApi, controlApi, evaluationApi, userAppSettings, loadAttempt]);

  if (data?.attempt !== loadAttempt) {
    return (
      <div className="start-page-loading">
        <Spin aria-label="正在加载开始使用清单" />
      </div>
    );
  }

  const overview = data.overview;
  const agentItems = data.agents?.items ?? [];
  const canManageAgents = data.agents?.canManage ?? false;
  const suites = data.suites ?? [];
  const activeUserApp = userAppSettings ?? data.userApp;
  const userAppEnabled = activeUserApp?.enabled ?? true;
  const boundAgentId = activeUserApp?.boundAgentDefinitionId ?? BUILTIN_AGENT_ID;
  const boundAgentItem = agentItems.find((item) => item.definition.id === boundAgentId);
  const boundAgentName =
    activeUserApp?.agent?.displayName ??
    boundAgentItem?.revision?.displayName ??
    (boundAgentId === BUILTIN_AGENT_ID ? "Hoox 默认助手" : boundAgentId);

  const customAgents = agentItems.filter((item) => item.definition.id !== BUILTIN_AGENT_ID);
  const publishedCustomAgents = customAgents.filter(
    (item) => item.definition.status === "published",
  );
  const unpublishedCustomDraft = customAgents.find(
    (item) => item.definition.status === "draft" || item.definition.status !== "published",
  );
  const latestCustomAgent = customAgents[0];
  const latestPublishedCustomAgent = publishedCustomAgents[0];

  const completedSuites = suites.filter((suite) => suite.recentBatch?.status === "completed");

  const step1Done = overview?.activeModel !== undefined;
  const step2Done = customAgents.length > 0;
  // 第三步「验证与评测」为推荐、可跳过：不阻断第四步发布，也不让上线进度卡住。
  const step3Done = completedSuites.length > 0;
  const step4Done = publishedCustomAgents.length > 0;

  const coreDoneCount = [step1Done, step2Done, step4Done].filter(Boolean).length;
  const coreProgressPercent = Math.round((coreDoneCount / 3) * 100);

  const step1State = step1Done ? "is-done" : "is-current";
  const step2State = step2Done ? "is-done" : step1Done ? "is-current" : "is-pending";
  const step3State = step3Done ? "is-done" : "is-recommended";
  const step4State = step4Done ? "is-done" : step1Done && step2Done ? "is-current" : "is-pending";

  const orderedAgents = [
    ...customAgents,
    ...agentItems.filter((item) => item.definition.id === BUILTIN_AGENT_ID),
  ].slice(0, 6);

  const activeModelSummary =
    overview?.activeModel === undefined
      ? "尚未在后台配置默认模型"
      : `${overview.activeModel.configuration.displayName} / ${overview.activeModel.configuration.defaultModelId}`;
  const activeMemoryEnabled = overview?.activeMemory?.configuration.enabled === true;
  const stats = overview?.statistics;

  return (
    <div className="admin-page agent-page-wide workspace-page start-page">
      <WorkspacePageHead
        title="将你的第一个业务 Agent 上线"
        description="配置模型、创建 Agent，并将已发布版本接入用户端或 API。"
        actions={
          !step1Done ? (
            <Button type="primary" onClick={() => onNavigate("/models")}>
              前往配置模型
            </Button>
          ) : !step2Done && canManageAgents ? (
            <Button type="primary" onClick={() => onNavigate("/agent-definitions/draft/new")}>
              新建 Agent
            </Button>
          ) : latestPublishedCustomAgent && userAppEnabled ? (
            <Button type="primary" href="/app">
              打开用户端 <ExportOutlined />
            </Button>
          ) : unpublishedCustomDraft ? (
            <Button
              type="primary"
              onClick={() =>
                onNavigate(
                  `/agent-definitions/${encodeURIComponent(unpublishedCustomDraft.definition.id)}`,
                )
              }
            >
              前往发布
            </Button>
          ) : (
            <Button type="primary" onClick={() => onNavigate("/user-app")}>
              前往用户端设置
            </Button>
          )
        }
      />
      {(data.overview === undefined || data.agents === undefined || data.suites === undefined) && (
        <div className="start-data-error" role="alert">
          <span>部分上线状态暂时无法读取。</span>
          <Button size="small" onClick={() => setLoadAttempt((count) => count + 1)}>
            重新读取
          </Button>
        </div>
      )}
      <section className="start-card start-steps-card" aria-label="开始使用步骤">
        <div className="start-card-head">
          <h2>上线检查清单</h2>{" "}
          <div className="start-progress-pill" role="status" aria-label="核心上线进度">
            <span>
              核心步骤 <strong>{coreDoneCount} / 3</strong>
              {step3Done ? " · 已完成推荐评测" : coreDoneCount === 3 ? " · 已上线（评测可选）" : ""}
            </span>
            <div className="start-progress-bar" aria-hidden="true">
              <div
                className="start-progress-bar-fill"
                style={{ width: `${coreProgressPercent}%` }}
              />
            </div>
          </div>
        </div>
        <ol className="start-steps-list">
          <li className={`start-step-row ${step1State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step1Done ? "✓" : "1"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>1. 配置模型服务</strong>
                <Tag>{step1Done ? "已就绪" : "待配置"}</Tag>
              </div>
              <p className="start-step-desc">接入模型供应商，选择平台默认模型。</p>
              <div className="start-step-fact">
                <span>当前默认模型：</span>
                <code>{activeModelSummary}</code>
              </div>
            </div>
            <div className="start-step-actions">
              <Button size="small" type="default" onClick={() => onNavigate("/models")}>
                {step1Done ? "管理模型" : "前往配置模型"}
              </Button>
            </div>
          </li>

          <li className={`start-step-row ${step2State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step2Done ? "✓" : "2"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>2. 新建并配置 Agent</strong>
                <Tag>{step2Done ? `已创建 ${customAgents.length} 个` : "待创建"}</Tag>
              </div>
              <p className="start-step-desc">设置名称、指令和工具，保存为草稿。</p>
              <div className="start-step-fact">
                {latestCustomAgent ? (
                  <span>
                    最近 Agent：
                    <strong>
                      {latestCustomAgent.revision?.displayName ?? latestCustomAgent.definition.id}
                    </strong>
                    （
                    {latestCustomAgent.revision
                      ? `第 ${latestCustomAgent.revision.revision} 版`
                      : "暂无版本"}
                    · {latestCustomAgent.definition.status === "published" ? "已发布" : "草稿"}）
                  </span>
                ) : (
                  <span>尚未创建自定义业务 Agent（内置「Hoox 默认助手」可直接使用）</span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              {canManageAgents && (
                <Button
                  size="small"
                  type="default"
                  onClick={() => onNavigate("/agent-definitions/draft/new")}
                >
                  新建 Agent
                </Button>
              )}
              {latestCustomAgent && (
                <Button
                  size="small"
                  onClick={() =>
                    onNavigate(
                      `/agent-definitions/${encodeURIComponent(latestCustomAgent.definition.id)}`,
                    )
                  }
                >
                  查看详情
                </Button>
              )}
            </div>
          </li>

          <li className={`start-step-row ${step3State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step3Done ? "✓" : "3"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>3. 验证与评测</strong>
                <Tag>推荐</Tag>
                <Tag>{step3Done ? "已完成验证" : "可跳过"}</Tag>
              </div>
              <p className="start-step-desc">
                在 Playground 试聊，或用评测集验证关键场景。跳过本步不影响直接发布。
              </p>
              <div className="start-step-fact">
                {step3Done ? (
                  <span>
                    已完成 {completedSuites.length} 个评测集的运行验证（共 {suites.length}{" "}
                    个评测集）
                  </span>
                ) : suites.length > 0 ? (
                  <span>已有 {suites.length} 个评测集，尚未完成评测运行；可先验证或直接发布</span>
                ) : (
                  <span>尚未创建评测集；可直接在 Playground 试跑，或跳过本步前往发布</span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              <Button size="small" onClick={() => onNavigate("/playground")}>
                在 Playground 试跑
              </Button>
              <Button size="small" onClick={() => onNavigate("/evaluations")}>
                前往评测
              </Button>
            </div>
          </li>

          <li className={`start-step-row ${step4State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step4Done ? "✓" : "4"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>4. 发布并配置用户端或 API</strong>
                <Tag>{step4Done ? `已上线 ${publishedCustomAgents.length} 个` : "待发布"}</Tag>
              </div>
              <p className="start-step-desc">
                发布后即可通过 API 调用；要提供网页对话，请在用户端设置中绑定 Agent。
              </p>
              <div className="start-step-fact">
                {userAppEnabled ? (
                  <span>
                    自带用户端（<code>/app</code>）当前绑定：<strong>{boundAgentName}</strong>
                    {latestPublishedCustomAgent
                      ? ` · 已发布业务 Agent：${
                          latestPublishedCustomAgent.revision?.displayName ??
                          latestPublishedCustomAgent.definition.id
                        }`
                      : unpublishedCustomDraft
                        ? ` · 「${
                            unpublishedCustomDraft.revision?.displayName ??
                            unpublishedCustomDraft.definition.id
                          }」草稿已就绪`
                        : ""}
                  </span>
                ) : (
                  <span>
                    自带用户端已关闭（访问 <code>/app</code> 返回 404）；可通过 API Key
                    调用全部已发布 Agent
                  </span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              {latestPublishedCustomAgent ? (
                <>
                  {userAppEnabled && (
                    <Button size="small" type="default" href="/app">
                      打开用户端 <ExportOutlined />
                    </Button>
                  )}
                  <Button size="small" type="default" onClick={() => onNavigate("/user-app")}>
                    前往用户端设置
                  </Button>
                  <Button size="small" onClick={() => onNavigate("/integration-api-keys")}>
                    API Key
                  </Button>
                </>
              ) : unpublishedCustomDraft ? (
                <>
                  <Button
                    size="small"
                    type="default"
                    onClick={() =>
                      onNavigate(
                        `/agent-definitions/${encodeURIComponent(unpublishedCustomDraft.definition.id)}`,
                      )
                    }
                  >
                    前往发布
                  </Button>
                  <Button size="small" onClick={() => onNavigate("/user-app")}>
                    用户端设置
                  </Button>
                </>
              ) : (
                <>
                  <Button size="small" onClick={() => onNavigate("/user-app")}>
                    用户端设置
                  </Button>
                  {userAppEnabled && (
                    <Button size="small" href="/app">
                      打开用户端 <ExportOutlined />
                    </Button>
                  )}
                </>
              )}
            </div>
          </li>
        </ol>
      </section>

      <section className="start-lower-grid">
        <div className="start-card">
          <div className="start-card-head">
            <h2>我的 Agent</h2>
            <div className="start-card-head-actions">
              <Button size="small" type="text" onClick={() => onNavigate("/agent-definitions")}>
                全部 →
              </Button>
              {canManageAgents && (
                <Button size="small" onClick={() => onNavigate("/agent-definitions/draft/new")}>
                  + 新建 Agent
                </Button>
              )}
            </div>
          </div>
          {orderedAgents.length === 0 ? (
            <div className="start-empty-box">暂无可查看的 Agent。</div>
          ) : (
            <ul className="start-agent-list">
              {orderedAgents.map(({ definition, revision }) => {
                const displayName = revision?.displayName ?? definition.id;
                const isBuiltin = definition.id === BUILTIN_AGENT_ID;
                const isPublished = definition.status === "published";
                const isBound = definition.id === boundAgentId;
                const isLiveInUserApp = isBound && userAppEnabled && isPublished;
                const avatarChar = Array.from(displayName)[0] ?? "A";
                return (
                  <li key={definition.id} className="start-agent-row">
                    <div className="start-agent-main">
                      <div
                        className={`start-agent-avatar${isBuiltin ? " is-neutral" : ""}`}
                        aria-hidden="true"
                      >
                        {avatarChar}
                      </div>
                      <div className="start-agent-info">
                        <div className="start-agent-name">
                          <strong>{displayName}</strong>
                          <Tag>
                            {isPublished ? "已发布" : "草稿"}
                            {revision ? ` · 第 ${revision.revision} 版` : ""}
                          </Tag>
                          {isBuiltin && <Tag>平台内置</Tag>}
                          {isLiveInUserApp && (
                            <span className="admin-pill admin-pill-lime">用户端使用中</span>
                          )}
                          {isBound && !userAppEnabled && isPublished && (
                            <Tag>已绑定·用户端关闭</Tag>
                          )}
                        </div>
                        <div className="start-agent-meta">
                          {isLiveInUserApp
                            ? "自带用户端（/app）与 API 可用"
                            : isPublished
                              ? "可通过 API Key 调用"
                              : "发布后可绑定用户端或供 API 调用"}{" "}
                          · 更新于{" "}
                          <time title={formatTimestamp(definition.updatedAt)}>
                            {formatCalendarDate(definition.updatedAt)}
                          </time>
                        </div>
                      </div>
                    </div>
                    <div className="start-agent-actions">
                      {isLiveInUserApp && (
                        <Button size="small" href="/app">
                          打开用户端 <ExportOutlined />
                        </Button>
                      )}
                      <Button
                        size="small"
                        onClick={() =>
                          onNavigate(`/agent-definitions/${encodeURIComponent(definition.id)}`)
                        }
                      >
                        {isPublished ? "管理" : "打开"}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="start-card">
          <div className="start-card-head">
            <h2>基础运行环境</h2>
            <Button size="small" type="text" onClick={() => onNavigate("/overview")}>
              概览驾驶舱 →
            </Button>
          </div>
          <ul className="start-infra-list">
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/models")}
              >
                <span className="start-infra-label">
                  <strong>默认模型</strong>
                  <span>{activeModelSummary}</span>
                </span>
                <span className="start-infra-right">
                  <Tag>{step1Done ? "已配置" : "待配置"}</Tag>
                  <span aria-hidden="true">→</span>
                </span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/sandboxes")}
              >
                <span className="start-infra-label">
                  <strong>沙箱服务</strong>
                  <span>
                    {stats ? `${stats.sandboxes.active} 个活跃实例` : "查看沙箱供应商与路由策略"}
                  </span>
                </span>
                <span className="start-infra-right">
                  <span>管理 →</span>
                </span>
              </button>
            </li>
            {publicationAccess && (
              <li>
                <button
                  type="button"
                  className="start-infra-link"
                  onClick={() => onNavigate("/skills")}
                >
                  <span className="start-infra-label">
                    <strong>已发布 Skill</strong>
                    <span>
                      {stats
                        ? `共 ${stats.skills.published} 个已发布 · ${stats.skills.installed} 次安装`
                        : "管理企业已发布 Skill"}
                    </span>
                  </span>
                  <span className="start-infra-right">
                    <span>管理 →</span>
                  </span>
                </button>
              </li>
            )}
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/memory")}
              >
                <span className="start-infra-label">
                  <strong>记忆服务</strong>
                  <span>
                    {activeMemoryEnabled
                      ? (overview?.activeMemory?.configuration.displayName ?? "已启用长期记忆")
                      : "未启用（按需开启长期记忆）"}
                  </span>
                </span>
                <span className="start-infra-right">
                  <Tag>{activeMemoryEnabled ? "已启用" : "未启用"}</Tag>
                  <span aria-hidden="true">→</span>
                </span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className="start-infra-link"
                onClick={() => onNavigate("/runs")}
              >
                <span className="start-infra-label">
                  <strong>近 24 小时运行</strong>
                  <span>
                    {stats
                      ? `${stats.runs.succeeded24h} 次成功 · ${stats.runs.failed24h} 次失败`
                      : "查看近期对话运行记录"}
                  </span>
                </span>
                <span className="start-infra-right">
                  <span>查看记录 →</span>
                </span>
              </button>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}
