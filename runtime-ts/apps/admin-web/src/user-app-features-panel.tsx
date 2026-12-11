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
    onDescription: t("allowsTheUserToConfigure"),
    offDescription: t("closedUserHidesAPersonalized"),
  },
  {
    key: "cloudDrive",
    title: t(USER_APP_FEATURE_LABELS.cloudDrive),
    icon: <CloudOutlined />,
    onDescription: t("allowsUsersToBrowseRetrieve"),
    offDescription: t("closedUserHidesTheCloud"),
  },
  {
    key: "scheduledTasks",
    title: t(USER_APP_FEATURE_LABELS.scheduledTasks),
    icon: <CalendarOutlined />,
    onDescription: t("allowsTheUserToCreate"),
    offDescription: t("closedTheUserHidesThe"),
  },
  {
    key: "skillCenter",
    title: t(USER_APP_FEATURE_LABELS.skillCenter),
    icon: <AppstoreOutlined />,
    onDescription: t("usersAreAllowedToBrowse"),
    offDescription: t("closedUserEndHidesThe"),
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
}: {
  readonly controlApi: AdminControlApiContract;
  readonly settings: UserAppFeatureSettingsDto;
  readonly onSaved: (next: UserAppFeatureSettingsDto) => void;
  readonly onReload: () => Promise<void>;
  readonly onGoToMailSettings: () => void;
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
            setCandidatesError(errorNotice(reason, adminNotice("failedToLoadTheList")));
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
      setValidationError(adminNotice("theMaximumNumberOfTeam"));
      return;
    }

    const trimmedMaxMembers = maxMembersInput.trim();
    let parsedMaxMembers: number | null = null;
    if (trimmedMaxMembers !== "") {
      const candidate = Number(trimmedMaxMembers);
      if (!Number.isSafeInteger(candidate) || candidate < 1 || candidate > 10000) {
        setValidationError(adminNotice("theMaximumNumberOfMembers"));
        return;
      }
      parsedMaxMembers = candidate;
    }

    if (typeof controlApi.updateUserAppFeatureSettings !== "function") {
      setSaveError(adminNotice("theCurrentControlClientHas"));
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
      setSaveNotice(adminNotice("functionSettingsAreSavedAnd"));
    } catch (reason) {
      if (isFeatureSettingsConflict(reason)) {
        pendingRequestRef.current = undefined;
        setConflictDetected(true);
        setSaveError(adminNotice("theFunctionalitySettingsHaveBeen"));
      } else {
        setSaveError(errorNotice(reason, adminNotice("failedToSaveFeatureSettings")));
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
          title={t("couldNotReadTheFull")}
          description={t("backendHasNotEnabledUser")}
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
          {t("saveFunctionSettings")}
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
                {t("reload")}
              </Button>
            ) : undefined
          }
        />
      )}

      <section className="user-app-feature-list" aria-label={t("userFunctionSwitchList")}>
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
                  <Tag>{features.teams ? t("on") : t("off")}</Tag>
                </div>
                <p>{features.teams ? t("usersAreAllowedToSwitch") : t("closedTheUserDoesNot")}</p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={features.teams}
              aria-label={features.teams ? t("closeTeamFunction") : t("startTeamFunction")}
              className={`identity-toggle${features.teams ? " checked" : ""}`}
              disabled={saving || settings.degraded}
              onClick={() => toggleFeature("teams")}
            >
              <span aria-hidden="true" />
            </button>
          </div>

          {features.teams && (
            <section className="user-app-team-subpanel" aria-label={t("teamDetails")}>
              {!isDegraded &&
                (!settings.mail.configured ? (
                  <div className="user-app-mail-callout is-warning" role="status">
                    <ExclamationCircleOutlined className="user-app-mail-callout-icon" />
                    <div className="user-app-mail-callout-copy">
                      <strong>{t("theEmailInvitationRequiresThe")}</strong>
                    </div>
                    <Button size="small" onClick={onGoToMailSettings}>
                      {t("goToConfigureSendingServices")}
                      <ArrowRightOutlined />
                    </Button>
                  </div>
                ) : (
                  <div className="user-app-mail-callout is-ready" role="status">
                    <CheckCircleOutlined className="user-app-mail-callout-icon" />
                    <div className="user-app-mail-callout-copy">
                      <strong>{t("sendingServiceReady")}</strong>
                    </div>
                  </div>
                ))}

              <details>
                <summary>{t("teamCreationPermissionsAndCeilings")}</summary>
                <div className="user-app-team-subsection">
                  <span className="user-app-field-label">{t("whoCanCreateATeam")}</span>
                  <fieldset className="user-app-mode-grid" aria-label={t("whoCanCreateATeam")}>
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
                      <p>{t("allRegisteredUsersAreFree")}</p>
                    </button>
                    <button
                      type="button"
                      aria-pressed={creationMode === "allowlist"}
                      className={`user-app-mode-card${creationMode === "allowlist" ? " is-selected" : ""}`}
                      disabled={saving || settings.degraded}
                      onClick={() => setCreationMode("allowlist")}
                    >
                      <div className="user-app-mode-head">
                        <strong>{t("onlySpecifiedUsersCanCreate")}</strong>
                        <Tag>{t("whiteList")}</Tag>
                      </div>
                      <p>{t("onlyTheSelectedUserBelow")}</p>
                    </button>
                  </fieldset>

                  {creationMode === "allowlist" && (
                    <section
                      className="user-app-creator-picker"
                      aria-label={t("userSelectionToAllowThe")}
                    >
                      <div className="user-app-creator-picker-head">
                        <strong>{t("allowsTheCreationOfTeam", creatorUserIds.length)}</strong>
                        <span className="user-app-muted">{t("noUserSelectedDoesNot")}</span>
                      </div>

                      <section
                        className="user-app-chip-wrap"
                        aria-label={t("listOfSelectedCreators")}
                      >
                        {creatorUserIds.length === 0 ? (
                          <span className="user-app-muted">{t("theUserHasNotBeen")}</span>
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
                                  aria-label={t("remove2", label)}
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
                        aria-label={t("searchForUsersWhoCan")}
                        placeholder={t("searchUsersByNameOr")}
                        value={searchQuery}
                        disabled={controlsDisabled}
                        onChange={(event) => setSearchQuery(event.target.value)}
                      />

                      {candidatesError && <Alert type="error" showIcon title={candidatesError} />}

                      {loadingCandidates ? (
                        <div className="user-app-candidate-loading">
                          <Spin size="small" />
                          <span className="user-app-muted">{t("loadingOptionalUsers")}</span>
                        </div>
                      ) : unselectedCandidates.length > 0 ? (
                        <ul
                          className="user-app-candidate-list"
                          aria-label={t("listOfOptionalUsers")}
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
                                  {t("add2")}
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <span className="user-app-muted">
                          {searchQuery.trim().length > 0
                            ? t("thereIsNoSuitableActive")
                            : t("allCurrentlyAvailableUsersHave")}
                        </span>
                      )}
                    </section>
                  )}
                </div>

                <div className="user-app-field-grid-2 user-app-team-quota-grid">
                  <label className="user-app-field" htmlFor={`${formId}-max-teams`}>
                    <span>{t("maximumNumberOfTeamCreations")}</span>
                    <Input
                      id={`${formId}-max-teams`}
                      type="number"
                      min={0}
                      max={100}
                      value={maxTeamsInput}
                      disabled={controlsDisabled}
                      onChange={(event) => setMaxTeamsInput(event.target.value)}
                    />
                    <small>{t("defaultDisbandedTeamsAreNot")}</small>
                  </label>

                  <label className="user-app-field" htmlFor={`${formId}-max-members`}>
                    <span>{t("maximumMembershipPerTeamOptional")}</span>
                    <Input
                      id={`${formId}-max-members`}
                      type="number"
                      min={1}
                      max={10000}
                      placeholder={t("leaveSpaceMeansNoLimit")}
                      value={maxMembersInput}
                      disabled={controlsDisabled}
                      onChange={(event) => setMaxMembersInput(event.target.value)}
                    />
                    <small>{t("leaveEmptyOpenTheUpper")}</small>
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
                      <Tag>{isOn ? t("on") : t("off")}</Tag>
                    </div>
                    <p>{isOn ? item.onDescription : item.offDescription}</p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isOn}
                  aria-label={`${isOn ? t("close") : t("open")}${item.title}`}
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
