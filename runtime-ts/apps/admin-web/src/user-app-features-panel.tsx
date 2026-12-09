import {
  AppstoreOutlined,
  ArrowRightOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  CloudOutlined,
  ControlOutlined,
  ExclamationCircleOutlined,
  PlusOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { Alert, Button, Input, Spin, Tag } from "antd";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AdminControlApiContract } from "./control-api.js";
import {
  isFeatureSettingsConflict,
  type SaveUserAppFeatureSettingsRequest,
  type TeamCreatorCandidateDto,
  USER_APP_FEATURE_LABELS,
  type UserAppFeatureSettingsDto,
  type UserAppFeatures,
} from "./user-app-api.js";

const SECONDARY_FEATURES: readonly {
  readonly key: Exclude<keyof UserAppFeatures, "teams">;
  readonly title: string;
  readonly icon: ReactNode;
  readonly onDescription: string;
  readonly offDescription: string;
}[] = [
  {
    key: "personalization",
    title: USER_APP_FEATURE_LABELS.personalization,
    icon: <ControlOutlined />,
    onDescription: "允许用户配置个人偏好（开启团队时可配置团队偏好），并在后续对话中自动生效。",
    offDescription:
      "已关闭：用户端隐藏个性化入口，用户的个性化偏好不再带入对话（不影响开发者配置的 Agent 指令）；已有内容保留，重新开启后原样恢复。",
  },
  {
    key: "cloudDrive",
    title: USER_APP_FEATURE_LABELS.cloudDrive,
    icon: <CloudOutlined />,
    onDescription: "允许用户在云盘中浏览、检索与导入跨对话的历史文件与交付物。",
    offDescription:
      "已关闭：用户端隐藏云盘入口并停用跨对话历史文件浏览与导入；当前对话附件、交付物与工作区照常；已有数据保留，重新开启后原样恢复。",
  },
  {
    key: "scheduledTasks",
    title: USER_APP_FEATURE_LABELS.scheduledTasks,
    icon: <CalendarOutlined />,
    onDescription: "允许用户创建按计划自动执行的定时任务。",
    offDescription:
      "已关闭：用户端隐藏定时任务入口，已有定时任务暂停不再执行；重新开启后错过的循环任务不补跑，错过的一次性任务补跑一次。",
  },
  {
    key: "skillCenter",
    title: USER_APP_FEATURE_LABELS.skillCenter,
    icon: <AppstoreOutlined />,
    onDescription: "允许用户在技能中心浏览、安装与管理技能。",
    offDescription:
      "已关闭：用户端隐藏技能中心入口并停用用户/团队自行安装的技能；开发者给 Agent 配置的技能照常；已有数据保留，重新开启后原样恢复。",
  },
];

function candidateLabel(candidate: TeamCreatorCandidateDto | undefined): string {
  const name = candidate?.displayName?.trim();
  if (name) return name;
  const email = candidate?.email?.trim();
  if (email) return email.split("@")[0] ?? email;
  return "已选用户";
}

function candidateInitial(label: string): string {
  const first = Array.from(label.trim())[0];
  return first ? first.toLocaleUpperCase() : "用";
}

export function UserAppFeaturesPanel({
  controlApi,
  settings,
  onSaved,
  onReload,
  onGoToMailSettings,
}: {
  readonly controlApi: AdminControlApiContract;
  readonly settings: UserAppFeatureSettingsDto;
  readonly onSaved: (next: UserAppFeatureSettingsDto) => void;
  readonly onReload: () => Promise<void>;
  readonly onGoToMailSettings: () => void;
}) {
  const formId = useId();
  const isDegraded = settings.degraded === true;
  const [features, setFeatures] = useState<UserAppFeatures>(settings.features);
  const [creationMode, setCreationMode] = useState<"all" | "allowlist">(settings.team.creationMode);
  const [creatorUserIds, setCreatorUserIds] = useState<readonly string[]>(
    settings.team.creatorUserIds,
  );
  const [maxTeamsInput, setMaxTeamsInput] = useState(String(settings.team.maxTeamsPerCreator));
  const [maxMembersInput, setMaxMembersInput] = useState(
    settings.team.maxMembersPerTeam === null ? "" : String(settings.team.maxMembersPerTeam),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [candidates, setCandidates] = useState<readonly TeamCreatorCandidateDto[]>([]);
  const [knownUsers, setKnownUsers] = useState<ReadonlyMap<string, TeamCreatorCandidateDto>>(
    () => new Map(),
  );
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [candidatesError, setCandidatesError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const controlsDisabled = saving || isDegraded;
  const [validationError, setValidationError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [conflictDetected, setConflictDetected] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string>();
  const pendingRequestRef = useRef<{
    readonly fingerprint: string;
    readonly requestId: string;
  }>(undefined);

  useEffect(() => {
    setFeatures(settings.features);
    setCreationMode(settings.team.creationMode);
    setCreatorUserIds(settings.team.creatorUserIds);
    setMaxTeamsInput(String(settings.team.maxTeamsPerCreator));
    setMaxMembersInput(
      settings.team.maxMembersPerTeam === null ? "" : String(settings.team.maxMembersPerTeam),
    );
    setConflictDetected(false);
    setSaveError(undefined);
    setValidationError(undefined);
  }, [settings]);

  // 当选择「只有指定用户能创建」时，从专用 team-creators 路由加载可选活跃登录账号。
  useEffect(() => {
    if (!features.teams || creationMode !== "allowlist") return;
    if (typeof controlApi.listTeamCreatorCandidates !== "function") return;
    let active = true;
    setLoadingCandidates(true);
    setCandidatesError(undefined);
    const trimmed = searchQuery.trim();
    const timer = window.setTimeout(
      () => {
        void controlApi
          .listTeamCreatorCandidates?.({
            ...(trimmed.length > 0 ? { query: trimmed } : {}),
            limit: 50,
          })
          .then((items) => {
            if (!active) return;
            setCandidates(items);
            setKnownUsers((current) => {
              const next = new Map(current);
              for (const item of items) next.set(item.userId, item);
              return next;
            });
          })
          .catch((reason: unknown) => {
            if (!active) return;
            setCandidatesError(
              reason instanceof Error ? reason.message : "加载可选用户列表失败，请稍后重试。",
            );
          })
          .finally(() => {
            if (active) setLoadingCandidates(false);
          });
      },
      trimmed.length === 0 ? 0 : 180,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [controlApi, creationMode, features.teams, searchQuery]);

  const unselectedCandidates = useMemo(
    () => candidates.filter((item) => !creatorUserIds.includes(item.userId)),
    [candidates, creatorUserIds],
  );

  const toggleFeature = (key: keyof UserAppFeatures) => {
    setSaveNotice(undefined);
    setFeatures((current) => ({ ...current, [key]: !current[key] }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || settings.degraded) return;
    setValidationError(undefined);
    setSaveError(undefined);
    setSaveNotice(undefined);
    setConflictDetected(false);

    const parsedMaxTeams = Number(maxTeamsInput.trim());
    if (
      maxTeamsInput.trim() === "" ||
      !Number.isSafeInteger(parsedMaxTeams) ||
      parsedMaxTeams < 0 ||
      parsedMaxTeams > 100
    ) {
      setValidationError("每人最多创建团队数须为 0 至 100 之间的整数。");
      return;
    }

    const trimmedMaxMembers = maxMembersInput.trim();
    let parsedMaxMembers: number | null = null;
    if (trimmedMaxMembers !== "") {
      const candidate = Number(trimmedMaxMembers);
      if (!Number.isSafeInteger(candidate) || candidate < 1 || candidate > 10000) {
        setValidationError("每个团队成员上限须留空（不限）或填写 1 至 10000 之间的整数。");
        return;
      }
      parsedMaxMembers = candidate;
    }

    if (typeof controlApi.updateUserAppFeatureSettings !== "function") {
      setSaveError("当前控制面客户端尚未支持修改用户端功能设置。");
      return;
    }

    const payloadBody = {
      features: { ...features },
      team: {
        creationMode,
        creatorUserIds: [...creatorUserIds],
        maxTeamsPerCreator: parsedMaxTeams,
        maxMembersPerTeam: parsedMaxMembers,
      },
      expectedGeneration: settings.generation,
    };
    const fingerprint = JSON.stringify(payloadBody);
    const requestId =
      pendingRequestRef.current?.fingerprint === fingerprint
        ? pendingRequestRef.current.requestId
        : crypto.randomUUID();
    pendingRequestRef.current = { fingerprint, requestId };

    const request: SaveUserAppFeatureSettingsRequest = {
      ...payloadBody,
      requestId,
    };

    setSaving(true);
    try {
      const updated = await controlApi.updateUserAppFeatureSettings(request);
      pendingRequestRef.current = undefined;
      onSaved(updated);
      setSaveNotice("功能设置已保存并立即生效。");
    } catch (reason) {
      if (isFeatureSettingsConflict(reason)) {
        pendingRequestRef.current = undefined;
        setConflictDetected(true);
        setSaveError("功能设置已被其他管理员更新，请重新加载最新配置后再保存。");
      } else {
        setSaveError(reason instanceof Error ? reason.message : "保存功能设置失败，请稍后重试。");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="user-app-stack" onSubmit={(event) => void handleSubmit(event)}>
      {isDegraded && (
        <Alert
          type="info"
          showIcon
          title="当前无法读取完整的用户端功能开关配置，以下仅作只读展示"
          description="后端尚未启用用户端功能开关接口或返回结构异常，为避免覆盖真实配置，暂不支持保存。"
        />
      )}

      <div className="admin-card user-app-feature-summary">
        <div>
          <h2>{Object.values(features).filter(Boolean).length} / 5 已开启</h2>
          <p>关闭功能会隐藏入口并暂停使用，重新开启后可继续使用历史数据。</p>
        </div>
        <Button type="primary" htmlType="submit" loading={saving} disabled={isDegraded}>
          保存功能设置
        </Button>
      </div>

      {saveNotice && <Alert type="success" showIcon title={saveNotice} />}
      {validationError && <Alert type="error" showIcon title={validationError} />}
      {saveError && (
        <Alert
          type="error"
          showIcon
          title={saveError}
          action={
            conflictDetected ? (
              <Button size="small" onClick={() => void onReload()}>
                重新加载
              </Button>
            ) : undefined
          }
        />
      )}

      <section className="user-app-feature-list" aria-label="用户端功能开关列表">
        {/* 1. 团队（开启时在下方直接展开细项） */}
        <div className="user-app-feature-item">
          <div className={`user-app-feature-head${features.teams ? "" : " is-disabled"}`}>
            <div className="user-app-feature-main">
              <span className="user-app-feature-icon" aria-hidden="true">
                <TeamOutlined />
              </span>
              <div className="user-app-feature-copy">
                <div className="user-app-feature-title-row">
                  <strong>{USER_APP_FEATURE_LABELS.teams}</strong>
                  <Tag>{features.teams ? "已开启" : "已关闭"}</Tag>
                </div>
                <p>
                  {features.teams
                    ? "允许用户在用户端切换、创建团队并邀请同事协作，下方可配置创建权限与人数上限。"
                    : "已关闭：用户端不出现任何团队入口，也无法通过邀请加入；已有团队与团队对话只隐藏、不删除，重新开启后原样恢复。"}
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={features.teams}
              aria-label={features.teams ? "关闭团队功能" : "开启团队功能"}
              className={`identity-toggle${features.teams ? " checked" : ""}`}
              disabled={saving || settings.degraded}
              onClick={() => toggleFeature("teams")}
            >
              <span aria-hidden="true" />
            </button>
          </div>

          {features.teams && (
            <section className="user-app-team-subpanel" aria-label="团队详细配置">
              {!isDegraded &&
                (!settings.mail.configured ? (
                  <div className="user-app-mail-callout is-warning" role="status">
                    <ExclamationCircleOutlined className="user-app-mail-callout-icon" />
                    <div className="user-app-mail-callout-copy">
                      <strong>按邮箱邀请需要先配置发信服务才能使用</strong>
                      <p>
                        当前未配置发信邮箱与
                        SMTP，用户端的「邮箱邀请」入口将不可用并说明原因；「邀请链接」可正常使用。
                      </p>
                    </div>
                    <Button size="small" onClick={onGoToMailSettings}>
                      前往配置发信服务 <ArrowRightOutlined />
                    </Button>
                  </div>
                ) : (
                  <div className="user-app-mail-callout is-ready" role="status">
                    <CheckCircleOutlined className="user-app-mail-callout-icon" />
                    <div className="user-app-mail-callout-copy">
                      <strong>发信服务已就绪</strong>
                      <p>已配置发信服务，用户端可正常使用邀请链接与按邮箱邀请。</p>
                    </div>
                  </div>
                ))}

              <details>
                <summary>团队创建权限与人数上限</summary>
                <div className="user-app-team-subsection">
                  <span className="user-app-field-label">谁能创建团队</span>
                  <fieldset className="user-app-mode-grid" aria-label="谁能创建团队">
                    <button
                      type="button"
                      aria-pressed={creationMode === "all"}
                      className={`user-app-mode-card${creationMode === "all" ? " is-selected" : ""}`}
                      disabled={saving || settings.degraded}
                      onClick={() => setCreationMode("all")}
                    >
                      <div className="user-app-mode-head">
                        <strong>所有用户都能创建</strong>
                        <Tag>默认</Tag>
                      </div>
                      <p>所有已登录用户均可自主创建团队，受下方单人创建数量上限约束。</p>
                    </button>
                    <button
                      type="button"
                      aria-pressed={creationMode === "allowlist"}
                      className={`user-app-mode-card${creationMode === "allowlist" ? " is-selected" : ""}`}
                      disabled={saving || settings.degraded}
                      onClick={() => setCreationMode("allowlist")}
                    >
                      <div className="user-app-mode-head">
                        <strong>只有指定用户能创建</strong>
                        <Tag>白名单</Tag>
                      </div>
                      <p>仅下方选中的用户可创建团队；未授权用户仍可通过邀请加入已有团队。</p>
                    </button>
                  </fieldset>

                  {creationMode === "allowlist" && (
                    <section
                      className="user-app-creator-picker"
                      aria-label="允许创建团队的用户选择器"
                    >
                      <div className="user-app-creator-picker-head">
                        <strong>允许创建团队的用户（已选 {creatorUserIds.length} 人）</strong>
                        <span className="user-app-muted">未选中用户在用户端不显示创建入口</span>
                      </div>

                      <section className="user-app-chip-wrap" aria-label="已选创建者名单">
                        {creatorUserIds.length === 0 ? (
                          <span className="user-app-muted">
                            暂未选择用户，当前无人可创建新团队。
                          </span>
                        ) : (
                          creatorUserIds.map((userId) => {
                            const user = knownUsers.get(userId);
                            const label = candidateLabel(user);
                            return (
                              <span className="user-app-user-chip" key={userId}>
                                <span className="user-app-chip-avatar" aria-hidden="true">
                                  {candidateInitial(label)}
                                </span>
                                <strong>{label}</strong>
                                {user?.email && (
                                  <span className="user-app-chip-email">{user.email}</span>
                                )}
                                <button
                                  type="button"
                                  aria-label={`移除 ${label}`}
                                  disabled={controlsDisabled}
                                  onClick={() =>
                                    setCreatorUserIds((current) =>
                                      current.filter((id) => id !== userId),
                                    )
                                  }
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })
                        )}
                      </section>

                      <Input
                        aria-label="搜索可创建团队的用户"
                        placeholder="按姓名或邮箱搜索用户并添加…"
                        value={searchQuery}
                        disabled={controlsDisabled}
                        onChange={(event) => setSearchQuery(event.target.value)}
                      />

                      {candidatesError && <Alert type="error" showIcon title={candidatesError} />}

                      {loadingCandidates ? (
                        <div className="user-app-candidate-loading">
                          <Spin size="small" />
                          <span className="user-app-muted">正在加载可选用户…</span>
                        </div>
                      ) : unselectedCandidates.length > 0 ? (
                        <ul className="user-app-candidate-list" aria-label="可选用户列表">
                          {unselectedCandidates.map((candidate) => {
                            const label = candidateLabel(candidate);
                            return (
                              <li className="user-app-candidate-row" key={candidate.userId}>
                                <div className="user-app-candidate-info">
                                  <span className="user-app-candidate-avatar" aria-hidden="true">
                                    {candidateInitial(label)}
                                  </span>
                                  <div>
                                    <strong>{label}</strong>
                                    {candidate.email && (
                                      <div className="user-app-muted">{candidate.email}</div>
                                    )}
                                  </div>
                                </div>
                                <Button
                                  size="small"
                                  icon={<PlusOutlined />}
                                  disabled={controlsDisabled}
                                  onClick={() =>
                                    setCreatorUserIds((current) =>
                                      current.includes(candidate.userId)
                                        ? current
                                        : [...current, candidate.userId],
                                    )
                                  }
                                >
                                  添加
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <span className="user-app-muted">
                          {searchQuery.trim().length > 0
                            ? "没有匹配的可选活跃登录账号。"
                            : "当前所有可选用户均已加入名单。"}
                        </span>
                      )}
                    </section>
                  )}
                </div>

                <div className="user-app-field-grid-2 user-app-team-quota-grid">
                  <label className="user-app-field" htmlFor={`${formId}-max-teams`}>
                    <span>每人最多创建团队数</span>
                    <Input
                      id={`${formId}-max-teams`}
                      type="number"
                      min={0}
                      max={100}
                      value={maxTeamsInput}
                      disabled={controlsDisabled}
                      onChange={(event) => setMaxTeamsInput(event.target.value)}
                    />
                    <small>默认 3。解散的团队不占额度；调低上限不影响已有团队。</small>
                  </label>

                  <label className="user-app-field" htmlFor={`${formId}-max-members`}>
                    <span>每个团队成员上限（可选）</span>
                    <Input
                      id={`${formId}-max-members`}
                      type="number"
                      min={1}
                      max={10000}
                      placeholder="留空表示不限制"
                      value={maxMembersInput}
                      disabled={controlsDisabled}
                      onChange={(event) => setMaxMembersInput(event.target.value)}
                    />
                    <small>
                      留空 = 不限；上限包含负责人，达到上限时无法通过链接或邮箱加入新成员。
                    </small>
                  </label>
                </div>
              </details>
            </section>
          )}
        </div>

        {/* 2~5. 个性化 / 云盘 / 定时任务 / 技能中心 */}
        {SECONDARY_FEATURES.map((item) => {
          const isOn = features[item.key];
          return (
            <div className="user-app-feature-item" key={item.key}>
              <div className={`user-app-feature-head${isOn ? "" : " is-disabled"}`}>
                <div className="user-app-feature-main">
                  <span className="user-app-feature-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  <div className="user-app-feature-copy">
                    <div className="user-app-feature-title-row">
                      <strong>{item.title}</strong>
                      <Tag>{isOn ? "已开启" : "已关闭"}</Tag>
                    </div>
                    <p>{isOn ? item.onDescription : item.offDescription}</p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isOn}
                  aria-label={`${isOn ? "关闭" : "开启"}${item.title}`}
                  className={`identity-toggle${isOn ? " checked" : ""}`}
                  disabled={saving || settings.degraded}
                  onClick={() => toggleFeature(item.key)}
                >
                  <span aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </section>
    </form>
  );
}
