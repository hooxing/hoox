import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { PageAction } from "./platform-page.js";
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
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import { Alert, Button, Input, Spin, Tag } from "antd";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { AdminControlApiContract } from "./control-api.js";
import {
  isFeatureSettingsConflict,
  type SaveUserAppFeatureSettingsRequest,
  type TeamCreatorCandidateDto,
  USER_APP_FEATURE_LABELS,
  type UserAppFeatureSettingsDto,
  type UserAppFeatures,
} from "./user-app-api.js";

const SECONDARY_FEATURES = (
  t: AdminTranslate = zh,
): readonly {
  readonly key: Exclude<keyof UserAppFeatures, "teams">;
  readonly title: string;
  readonly icon: ReactNode;
  readonly onDescription: string;
  readonly offDescription: string;
}[] => [
  {
    key: "personalization",
    title: t(USER_APP_FEATURE_LABELS.personalization),
    icon: <ControlOutlined />,
    onDescription: t("personalizationOn"),
    offDescription: t("personalizationOff"),
  },
  {
    key: "cloudDrive",
    title: t(USER_APP_FEATURE_LABELS.cloudDrive),
    icon: <CloudOutlined />,
    onDescription: t("driveOn"),
    offDescription: t("driveOff"),
  },
  {
    key: "scheduledTasks",
    title: t(USER_APP_FEATURE_LABELS.scheduledTasks),
    icon: <CalendarOutlined />,
    onDescription: t("scheduledTasksOn"),
    offDescription: t("scheduledTasksOff"),
  },
  {
    key: "skillCenter",
    title: t(USER_APP_FEATURE_LABELS.skillCenter),
    icon: <AppstoreOutlined />,
    onDescription: t("skillsCenterOn"),
    offDescription: t("skillsCenterOff"),
  },
];

function candidateLabel(
  candidate: TeamCreatorCandidateDto | undefined,
  t: AdminTranslate = zh,
): string {
  const name = candidate?.displayName?.trim();
  if (name) return name;
  const email = candidate?.email?.trim();
  if (email) return email.split("@")[0] ?? email;
  return t("selectedUsers");
}

export function UserAppFeaturesPanel({
  controlApi,
  settings,
  onSaved,
  onReload,
  onGoToMailSettings,
  agentIgnoringSkills,
}: {
  readonly controlApi: AdminControlApiContract;
  readonly settings: UserAppFeatureSettingsDto;
  readonly onSaved: (next: UserAppFeatureSettingsDto) => void;
  readonly onReload: () => Promise<void>;
  readonly onGoToMailSettings: () => void;
  /** 绑定 Agent 不使用空间 Skill 时传它的标识。 */
  readonly agentIgnoringSkills?: string;
}) {
  const { t } = useAdminCopy();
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
  const [candidatesError, setCandidatesError] = useAdminNotice();
  const [saving, setSaving] = useState(false);
  const controlsDisabled = saving || isDegraded;
  const [validationError, setValidationError] = useAdminNotice();
  const [saveError, setSaveError] = useAdminNotice();
  const [conflictDetected, setConflictDetected] = useState(false);
  const [saveNotice, setSaveNotice] = useAdminNotice();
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
  }, [settings, setSaveError, setValidationError]);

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
            setCandidatesError(errorNotice(reason, adminNotice("selectableUsersError")));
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
  }, [controlApi, creationMode, features.teams, searchQuery, setCandidatesError]);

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
      setValidationError(adminNotice("teamsPerPersonRange"));
      return;
    }

    const trimmedMaxMembers = maxMembersInput.trim();
    let parsedMaxMembers: number | null = null;
    if (trimmedMaxMembers !== "") {
      const candidate = Number(trimmedMaxMembers);
      if (!Number.isSafeInteger(candidate) || candidate < 1 || candidate > 10000) {
        setValidationError(adminNotice("teamMembersRange"));
        return;
      }
      parsedMaxMembers = candidate;
    }

    if (typeof controlApi.updateUserAppFeatureSettings !== "function") {
      setSaveError(adminNotice("controlClientNoFeatureEdit"));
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
      setSaveNotice(adminNotice("featuresSaved"));
    } catch (reason) {
      if (isFeatureSettingsConflict(reason)) {
        pendingRequestRef.current = undefined;
        setConflictDetected(true);
        setSaveError(adminNotice("featuresConflict"));
      } else {
        setSaveError(errorNotice(reason, adminNotice("featuresSaveError")));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form id={formId} className="user-app-stack" onSubmit={(event) => void handleSubmit(event)}>
      {isDegraded && (
        <Alert
          type="info"
          showIcon
          title={t("featuresReadOnly")}
          description={t("featuresReadOnlyDetail")}
        />
      )}

      <PageAction>
        <Button
          form={formId}
          type="primary"
          htmlType="submit"
          loading={saving}
          disabled={isDegraded}
        >
          {t("saveFeatureSettings")}
        </Button>
      </PageAction>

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
                {t("reloadSettings")}
              </Button>
            ) : undefined
          }
        />
      )}

      <section className="user-app-feature-list" aria-label={t("featureToggleList")}>
        {/* 1. 团队（开启时在下方直接展开细项） */}
        <div className="user-app-feature-item">
          <div className={`user-app-feature-head${features.teams ? "" : " is-disabled"}`}>
            <div className="user-app-feature-main">
              <span className="user-app-feature-icon" aria-hidden="true">
                <TeamOutlined />
              </span>
              <div className="user-app-feature-copy">
                <div className="user-app-feature-title-row">
                  <strong>{t(USER_APP_FEATURE_LABELS.teams)}</strong>
                  <Tag>{features.teams ? t("statusOn") : t("statusOff")}</Tag>
                </div>
                <p>{features.teams ? t("teamsOn") : t("teamsOff")}</p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={features.teams}
              aria-label={features.teams ? t("turnOffTeams") : t("turnOnTeams")}
              className={`identity-toggle${features.teams ? " checked" : ""}`}
              disabled={saving || settings.degraded}
              onClick={() => toggleFeature("teams")}
            >
              <span aria-hidden="true" />
            </button>
          </div>

          {features.teams && (
            <section className="user-app-team-subpanel" aria-label={t("teamSettings")}>
              {!isDegraded &&
                (!settings.mail.configured ? (
                  <div className="user-app-mail-callout is-warning" role="status">
                    <ExclamationCircleOutlined className="user-app-mail-callout-icon" />
                    <div className="user-app-mail-callout-copy">
                      <strong>{t("emailInviteNeedsSender")}</strong>
                    </div>
                    <Button size="small" onClick={onGoToMailSettings}>
                      {t("goConfigureSender")}
                      <ArrowRightOutlined />
                    </Button>
                  </div>
                ) : (
                  <div className="user-app-mail-callout is-ready" role="status">
                    <CheckCircleOutlined className="user-app-mail-callout-icon" />
                    <div className="user-app-mail-callout-copy">
                      <strong>{t("senderReady")}</strong>
                    </div>
                  </div>
                ))}

              <details>
                <summary>{t("teamCreationAndLimits")}</summary>
                <div className="user-app-team-subsection">
                  <span className="user-app-field-label">{t("whoCanCreateTeams")}</span>
                  <fieldset className="user-app-mode-grid" aria-label={t("whoCanCreateTeams")}>
                    <button
                      type="button"
                      aria-pressed={creationMode === "all"}
                      className={`user-app-mode-card${creationMode === "all" ? " is-selected" : ""}`}
                      disabled={saving || settings.degraded}
                      onClick={() => setCreationMode("all")}
                    >
                      <div className="user-app-mode-head">
                        <strong>{t("allUsersCanCreate")}</strong>
                        <Tag>{t("default")}</Tag>
                      </div>
                      <p>{t("allUsersCanCreateHint")}</p>
                    </button>
                    <button
                      type="button"
                      aria-pressed={creationMode === "allowlist"}
                      className={`user-app-mode-card${creationMode === "allowlist" ? " is-selected" : ""}`}
                      disabled={saving || settings.degraded}
                      onClick={() => setCreationMode("allowlist")}
                    >
                      <div className="user-app-mode-head">
                        <strong>{t("onlySelectedUsersCanCreate")}</strong>
                        <Tag>{t("allowlist")}</Tag>
                      </div>
                      <p>{t("allowlistHint")}</p>
                    </button>
                  </fieldset>

                  {creationMode === "allowlist" && (
                    <section
                      className="user-app-creator-picker"
                      aria-label={t("teamCreatorSelector")}
                    >
                      <div className="user-app-creator-picker-head">
                        <strong>{t("teamCreatorsSelected", creatorUserIds.length)}</strong>
                        <span className="user-app-muted">{t("unselectedNoCreate")}</span>
                      </div>

                      <section className="user-app-chip-wrap" aria-label={t("selectedCreatorList")}>
                        {creatorUserIds.length === 0 ? (
                          <span className="user-app-muted">{t("noCreatorsSelected")}</span>
                        ) : (
                          creatorUserIds.map((userId) => {
                            const user = knownUsers.get(userId);
                            const label = candidateLabel(user, t);
                            return (
                              <span className="user-app-user-chip" key={userId}>
                                <UserAvatar
                                  userId={userId}
                                  displayName={label}
                                  className="user-app-chip-avatar"
                                />
                                <strong>{label}</strong>
                                {user?.email && (
                                  <span className="user-app-chip-email">{user.email}</span>
                                )}
                                <button
                                  type="button"
                                  aria-label={t("removeItem", label)}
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
                        aria-label={t("searchTeamCreators")}
                        placeholder={t("searchTeamCreatorsPlaceholder")}
                        value={searchQuery}
                        disabled={controlsDisabled}
                        onChange={(event) => setSearchQuery(event.target.value)}
                      />

                      {candidatesError && <Alert type="error" showIcon title={candidatesError} />}

                      {loadingCandidates ? (
                        <div className="user-app-candidate-loading">
                          <Spin size="small" />
                          <span className="user-app-muted">{t("loadingSelectableUsers")}</span>
                        </div>
                      ) : unselectedCandidates.length > 0 ? (
                        <ul
                          className="user-app-candidate-list"
                          aria-label={t("selectableUsersList")}
                        >
                          {unselectedCandidates.map((candidate) => {
                            const label = candidateLabel(candidate, t);
                            return (
                              <li className="user-app-candidate-row" key={candidate.userId}>
                                <div className="user-app-candidate-info">
                                  <UserAvatar
                                    userId={candidate.userId}
                                    displayName={label}
                                    className="user-app-candidate-avatar"
                                  />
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
                                  {t("add")}
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <span className="user-app-muted">
                          {searchQuery.trim().length > 0
                            ? t("noMatchingActiveAccounts")
                            : t("allUsersAdded")}
                        </span>
                      )}
                    </section>
                  )}
                </div>

                <div className="user-app-field-grid-2 user-app-team-quota-grid">
                  <label className="user-app-field" htmlFor={`${formId}-max-teams`}>
                    <span>{t("maxTeamsPerPerson")}</span>
                    <Input
                      id={`${formId}-max-teams`}
                      type="number"
                      min={0}
                      max={100}
                      value={maxTeamsInput}
                      disabled={controlsDisabled}
                      onChange={(event) => setMaxTeamsInput(event.target.value)}
                    />
                    <small>{t("maxTeamsHint")}</small>
                  </label>

                  <label className="user-app-field" htmlFor={`${formId}-max-members`}>
                    <span>{t("maxMembersPerTeamOptional")}</span>
                    <Input
                      id={`${formId}-max-members`}
                      type="number"
                      min={1}
                      max={10000}
                      placeholder={t("blankMeansNoLimit")}
                      value={maxMembersInput}
                      disabled={controlsDisabled}
                      onChange={(event) => setMaxMembersInput(event.target.value)}
                    />
                    <small>{t("maxMembersHint")}</small>
                  </label>
                </div>
              </details>
            </section>
          )}
        </div>

        {/* 2~5. 个性化 / 云盘 / 定时任务 / 技能中心 */}
        {SECONDARY_FEATURES(t).map((item) => {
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
                      <Tag>{isOn ? t("statusOn") : t("statusOff")}</Tag>
                    </div>
                    <p>{isOn ? item.onDescription : item.offDescription}</p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isOn}
                  aria-label={`${isOn ? t("close") : t("turnOn")}${item.title}`}
                  className={`identity-toggle${isOn ? " checked" : ""}`}
                  disabled={saving || settings.degraded}
                  onClick={() => toggleFeature(item.key)}
                >
                  <span aria-hidden="true" />
                </button>
              </div>
              {item.key === "skillCenter" && isOn && agentIgnoringSkills !== undefined && (
                <Alert
                  type="warning"
                  showIcon
                  title={t("skillsCenterIgnoredByAgent")}
                  action={
                    <Link to={`/agent-definitions/${encodeURIComponent(agentIgnoringSkills)}`}>
                      {t("editBoundAgent")}
                    </Link>
                  }
                />
              )}
            </div>
          );
        })}
      </section>
    </form>
  );
}
