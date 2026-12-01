import { ExportOutlined } from "@ant-design/icons";
import type {
  AdminAgentDefinitionList,
  AdminControlOverviewDto,
  EvaluationSuiteSummary,
} from "@hoox/protocol";
import { Button, Spin, Tag } from "antd";
import { useEffect, useState } from "react";
import { availabilityText } from "./agent-definition-editor.js";
import { formatAgentTimestamp } from "./agent-harness.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";

const BUILTIN_AGENT_ID = "agent_default";

interface StartPageData {
  readonly overview?: AdminControlOverviewDto | undefined;
  readonly agents?: AdminAgentDefinitionList | undefined;
  readonly suites?: readonly EvaluationSuiteSummary[] | undefined;
}

export function AdminStartPage({
  controlApi,
  agentApi,
  evaluationApi,
  publicationAccess,
  onNavigate,
}: {
  readonly controlApi: AdminControlApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly publicationAccess: boolean;
  readonly onNavigate: (path: string) => void;
}) {
  const [data, setData] = useState<StartPageData>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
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

    void Promise.all([overviewTask, agentsTask, suitesTask]).then(([overview, agents, suites]) => {
      if (!active) return;
      setData({ overview, agents, suites });
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [agentApi, controlApi, evaluationApi]);

  const overview = data.overview;
  const agentItems = data.agents?.items ?? [];
  const canManageAgents = data.agents?.canManage ?? false;
  const suites = data.suites ?? [];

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

  if (loading) {
    return (
      <div className="start-page-loading">
        <Spin aria-label="正在加载开始使用清单" />
      </div>
    );
  }

  return (
    <div className="start-page">
      <section className="start-hero">
        <div>
          <h1>将你的第一个业务 Agent 上线</h1>
          <p>
            按步骤完成模型配置与 Agent
            创建后即可直接发布到工作台；验证与评测为推荐步骤，可按需跳过。
          </p>
        </div>
        <div className="start-progress-pill" role="status" aria-label="核心上线进度">
          <span>
            核心步骤 <strong>{coreDoneCount} / 3</strong>
            {step3Done ? " · 已完成推荐评测" : coreDoneCount === 3 ? " · 已上线（评测可选）" : ""}
          </span>
          <div className="start-progress-bar" aria-hidden="true">
            <div className="start-progress-bar-fill" style={{ width: `${coreProgressPercent}%` }} />
          </div>
        </div>
      </section>

      <section className="start-card start-steps-card" aria-label="开始使用步骤">
        <div className="start-card-head">
          <h2>上线检查清单</h2>
          <span className="start-muted">每步状态自动读取当前配置、Agent 与评测记录</span>
        </div>
        <ol className="start-steps-list">
          <li className={`start-step-row ${step1State}`}>
            <div className="start-step-indicator" aria-hidden="true">
              {step1Done ? "✓" : "1"}
            </div>
            <div className="start-step-body">
              <div className="start-step-title-line">
                <strong>1. 配置模型服务</strong>
                <Tag color={step1Done ? "success" : "processing"}>
                  {step1Done ? "已就绪" : "待配置"}
                </Tag>
              </div>
              <p className="start-step-desc">
                接入至少一个可用模型供应商并指定平台默认模型，供所有 Agent 复用或按需固定版本。
              </p>
              <div className="start-step-fact">
                <span>当前默认模型：</span>
                <code>{activeModelSummary}</code>
              </div>
            </div>
            <div className="start-step-actions">
              <Button
                size="small"
                type={step1Done ? "default" : "primary"}
                onClick={() => onNavigate("/models")}
              >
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
                <Tag color={step2Done ? "success" : step1Done ? "processing" : "default"}>
                  {step2Done ? `已创建 ${customAgents.length} 个` : "待创建"}
                </Tag>
              </div>
              <p className="start-step-desc">
                在创建页一次性配好名称、Agent 指令、模型、内置/外部工具与自带 Skill，保存后即生成第
                1 版草稿。
              </p>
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
                  type={!step2Done && step1Done ? "primary" : "default"}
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
                <Tag color="blue">推荐</Tag>
                <Tag color={step3Done ? "success" : "default"}>
                  {step3Done ? "已完成验证" : "可跳过"}
                </Tag>
              </div>
              <p className="start-step-desc">
                推荐先在 Playground
                试聊确认效果，或创建评测集验证关键场景与边界；跳过本步不影响直接发布，Agent
                上已配置的阻断级评测门槛照旧生效。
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
                <strong>4. 发布上线并交付工作台</strong>
                <Tag
                  color={step4Done ? "success" : step1Done && step2Done ? "processing" : "default"}
                >
                  {step4Done ? `已上线 ${publishedCustomAgents.length} 个` : "待发布"}
                </Tag>
              </div>
              <p className="start-step-desc">
                选择草稿版本发布并设定开放租户范围；上线后可一键在工作台打开，或复制直达链接交付团队成员使用。
              </p>
              <div className="start-step-fact">
                {latestPublishedCustomAgent ? (
                  <span>
                    已上线业务 Agent：
                    <strong>
                      {latestPublishedCustomAgent.revision?.displayName ??
                        latestPublishedCustomAgent.definition.id}
                    </strong>
                    （{availabilityText(latestPublishedCustomAgent.definition.availability)}）
                  </span>
                ) : unpublishedCustomDraft ? (
                  <span>
                    「
                    {unpublishedCustomDraft.revision?.displayName ??
                      unpublishedCustomDraft.definition.id}
                    」已就绪，可直接进入详情页发布上线
                  </span>
                ) : (
                  <span>当前尚未有自定义业务 Agent 上线（内置默认助手已在工作台可用）</span>
                )}
              </div>
            </div>
            <div className="start-step-actions">
              {latestPublishedCustomAgent ? (
                <>
                  <Button
                    size="small"
                    type="primary"
                    href={`/app?agent=${encodeURIComponent(latestPublishedCustomAgent.definition.id)}`}
                  >
                    在工作台打开 <ExportOutlined />
                  </Button>
                  <Button
                    size="small"
                    onClick={() =>
                      onNavigate(
                        `/agent-definitions/${encodeURIComponent(latestPublishedCustomAgent.definition.id)}`,
                      )
                    }
                  >
                    管理 Agent
                  </Button>
                </>
              ) : unpublishedCustomDraft ? (
                <Button
                  size="small"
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
                <Button size="small" href="/app">
                  打开工作台 <ExportOutlined />
                </Button>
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
                <Button
                  size="small"
                  type="primary"
                  onClick={() => onNavigate("/agent-definitions/draft/new")}
                >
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
                          <Tag color={isPublished ? "success" : "warning"}>
                            {isPublished ? "已发布" : "草稿"}
                            {revision ? ` · 第 ${revision.revision} 版` : ""}
                          </Tag>
                          {isBuiltin && <Tag>平台内置</Tag>}
                        </div>
                        <div className="start-agent-meta">
                          {availabilityText(definition.availability)} · 更新于{" "}
                          {formatAgentTimestamp(definition.updatedAt)}
                        </div>
                      </div>
                    </div>
                    <div className="start-agent-actions">
                      {isPublished && (
                        <Button
                          size="small"
                          href={`/app?agent=${encodeURIComponent(definition.id)}`}
                        >
                          工作台 <ExportOutlined />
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
                  <Tag color={step1Done ? "success" : "default"}>
                    {step1Done ? "已配置" : "待配置"}
                  </Tag>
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
                  <Tag color={activeMemoryEnabled ? "success" : "default"}>
                    {activeMemoryEnabled ? "已启用" : "未启用"}
                  </Tag>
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
