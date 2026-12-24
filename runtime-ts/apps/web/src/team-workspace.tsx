import { message, useWorkspaceCopy, type Message, type MessageKey } from "./i18n/copy.js";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Link2,
  LoaderCircle,
  Lock,
  Mail,
  Plus,
  Send,
  Settings,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useActionDialog } from "./action-dialog.js";
import {
  type AcceptTeamInvitationResult,
  ApiError,
  type CreateTeamLinkInvitationResult,
  type PendingTeamInvitationPage,
  type TeamCapabilities,
  type TeamEmailInvitationDto,
  type TeamInvitationDto,
  type TeamInvitationPage,
  type TeamInvitationPreviewDto,
  type TeamInvitationProof,
  type TeamInviteRole,
  type TeamMember,
  type TeamPersonalization,
  type TeamSummary,
} from "./api.js";
import {
  isPersonalizationTooLarge,
  PERSONALIZATION_MAX_CHARACTERS,
  personalizationSize,
} from "./personalization.js";
import { buildTeamInviteShareUrl } from "./site-route.js";
import {
  formatTeamDate,
  MemberAvatar,
  memberDisplayName,
  teamErrorMessage,
  teamMonogram,
  teamRoleBadgeClass,
  teamRoleLabel,
} from "./team-display.js";

export interface TeamWorkspaceApi {
  listTeams(): Promise<readonly TeamSummary[]>;
  createTeam(displayName: string): Promise<TeamSummary>;
  renameTeam?(teamId: string, displayName: string): Promise<TeamSummary>;
  leaveTeam?(teamId: string): Promise<void>;
  listTeamMembers(teamId: string): Promise<readonly TeamMember[]>;
  changeTeamMemberRole(
    teamId: string,
    userId: string,
    role: TeamMember["role"],
  ): Promise<TeamMember>;
  removeTeamMember(teamId: string, userId: string): Promise<void>;
  dissolveTeam(teamId: string): Promise<void>;
  getTeamPersonalization?(teamId: string): Promise<TeamPersonalization>;
  updateTeamPersonalization?(
    teamId: string,
    input: { readonly content: string; readonly expectedVersion: number },
  ): Promise<TeamPersonalization>;
  getTeamCapabilities?(): Promise<TeamCapabilities | undefined>;
  createTeamLinkInvitation?(
    teamId: string,
    role: TeamInviteRole,
  ): Promise<CreateTeamLinkInvitationResult & { readonly replacedInvitationId?: string }>;
  listTeamInvitations?(
    teamId: string,
    options?: { readonly cursor?: string; readonly limit?: number },
  ): Promise<TeamInvitationPage>;
  revokeTeamInvitation?(teamId: string, inviteId: string): Promise<void>;
  createTeamEmailInvitation?(
    teamId: string,
    input: { readonly email: string; readonly role: TeamInviteRole },
  ): Promise<TeamEmailInvitationDto>;
  resendTeamEmailInvitation?(teamId: string, inviteId: string): Promise<TeamEmailInvitationDto>;
  listPendingTeamInvitations?(options?: {
    readonly cursor?: string;
    readonly limit?: number;
  }): Promise<PendingTeamInvitationPage>;
  previewTeamInvitation?(proof: TeamInvitationProof): Promise<TeamInvitationPreviewDto>;
  acceptTeamInvitation?(proof: TeamInvitationProof): Promise<AcceptTeamInvitationResult>;
  ignoreTeamEmailInvitation?(inviteId: string): Promise<void>;
}

/** 生效中的邀请按类型拆分；面板与管理弹窗共用，避免两处状态判定分叉。 */
export function activeInvitationsOf(invitations: readonly TeamInvitationDto[]) {
  return {
    links: invitations.filter(
      (item): item is Extract<TeamInvitationDto, { kind: "link" }> =>
        item.kind === "link" && item.status === "active",
    ),
    emails: invitations.filter(
      (item): item is TeamEmailInvitationDto => item.kind === "email" && item.status === "active",
    ),
  };
}

const EMAIL_DELIVERY_LABELS: Readonly<
  Record<TeamEmailInvitationDto["deliveryStatus"], MessageKey>
> = Object.freeze({
  queued: "emailDeliveryQueued",
  sending: "emailDeliverySending",
  sent: "emailDeliverySent",
  failed: "emailDeliveryNotSent",
  unknown: "emailDeliveryUnconfirmed",
});

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const TEAM_SIDEBAR_EXPANDED_KEY_PREFIX = "hoox.team-sidebar-expanded.v1:";

export type TeamSidebarExpandPreference = "expanded" | "collapsed";

function teamSidebarExpandStorageKey(userId: string, teamId: string): string {
  return `${TEAM_SIDEBAR_EXPANDED_KEY_PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(teamId)}`;
}

/** 读取指定用户在指定团队下的侧栏展开偏好；未手动操作或存储不可用时返回 undefined，交由默认规则决定。 */
export function readTeamSidebarExpandPreference(
  userId: string,
  teamId: string,
  storage: Storage | undefined = typeof window !== "undefined" ? window.localStorage : undefined,
): TeamSidebarExpandPreference | undefined {
  if (!userId || !teamId || storage === undefined) return undefined;
  try {
    const raw = storage.getItem(teamSidebarExpandStorageKey(userId, teamId));
    return raw === "expanded" || raw === "collapsed" ? raw : undefined;
  } catch {
    // 浏览器禁用或限制 localStorage 时退化为默认折叠规则，不中断侧栏交互。
    return undefined;
  }
}

/** 按用户与团队维度记录侧栏手动展开/折叠状态，刷新及重新登录后保持。 */
export function writeTeamSidebarExpandPreference(
  userId: string,
  teamId: string,
  preference: TeamSidebarExpandPreference,
  storage: Storage | undefined = typeof window !== "undefined" ? window.localStorage : undefined,
): void {
  if (!userId || !teamId || storage === undefined) return;
  try {
    storage.setItem(teamSidebarExpandStorageKey(userId, teamId), preference);
  } catch {
    // 浏览器禁用或配额不足时保留当前会话内的内存展开态，不中断侧栏交互。
  }
}

/**
 * 侧栏当前团队区块：默认折叠为单行轻量小条，展开后展示当前团队对话与团队设置入口；
 * 团队列表与切换统一收口在侧栏底部的用户名栏（账号菜单）中。
 */
export function TeamSidebarSection({
  team,
  taskCount,
  hasRunningThread = false,
  expanded,
  onToggleExpanded,
  onOpenSettings,
  onNewTeamThread,
  teams = [],
  onSelectTeam,
  children,
}: {
  readonly teams?: readonly TeamSummary[];
  readonly onSelectTeam?: (teamId: string) => void;
  readonly team: TeamSummary;
  readonly taskCount: number;
  readonly hasRunningThread?: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onOpenSettings: () => void;
  readonly onNewTeamThread: () => void;
  readonly children?: ReactNode;
}) {
  const { t, locale } = useWorkspaceCopy();
  const panelId = useId();
  const listId = useId();
  const [switching, setSwitching] = useState(false);
  const canSwitch = teams.length > 1 && onSelectTeam !== undefined;
  return (
    <section
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !switching) return;
        event.stopPropagation();
        setSwitching(false);
      }}
      className={`team-sidebar-section${expanded ? " is-expanded" : ""}`}
      aria-label={t("currentNamedTeam", team.displayName)}
    >
      <div className="team-sidebar-header">
        <button
          type="button"
          className="team-sidebar-toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          aria-label={t("teamConversationCount", team.displayName, taskCount)}
          onClick={onToggleExpanded}
        >
          <span className="team-monogram is-sm" aria-hidden="true">
            {teamMonogram(team.displayName, t)}
          </span>
          <strong className="team-sidebar-name" title={team.displayName}>
            {team.displayName}
          </strong>
          {!expanded && hasRunningThread && (
            <span
              className="thread-running-indicator is-team-summary"
              role="status"
              aria-label={t("running")}
              title={t("running")}
            >
              <LoaderCircle className="spin" size={12} aria-hidden="true" />
            </span>
          )}
          <span className="team-sidebar-count" aria-hidden="true">
            {new Intl.NumberFormat(locale).format(taskCount)}
          </span>
          <span className="team-sidebar-chevron" aria-hidden="true">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        </button>
        <div className="team-sidebar-actions">
          {canSwitch && (
            <button
              type="button"
              className="team-icon-btn"
              title={t("switchTeam")}
              aria-label={t("switchTeam")}
              aria-expanded={switching}
              aria-controls={switching ? listId : undefined}
              onClick={() => setSwitching((open) => !open)}
            >
              <ChevronsUpDown size={15} />
            </button>
          )}
          <button
            type="button"
            className="team-icon-btn"
            title={t("newTeamConversation")}
            aria-label={t("newConversationInTeam", team.displayName)}
            onClick={onNewTeamThread}
          >
            <Plus size={15} />
          </button>
        </div>
      </div>
      {canSwitch && switching && (
        <ul
          id={listId}
          className="account-menu-team-list team-switch-list"
          aria-label={t("myTeams")}
        >
          {teams.map((candidate) => {
            const current = candidate.id === team.id;
            return (
              <li
                className={`account-menu-team-row${current ? " is-selected" : ""}`}
                key={candidate.id}
              >
                <button
                  type="button"
                  className="team-switch-option"
                  aria-current={current ? "true" : undefined}
                  onClick={() => {
                    setSwitching(false);
                    onSelectTeam(candidate.id);
                  }}
                >
                  <span className="team-monogram is-sm" aria-hidden="true">
                    {teamMonogram(candidate.displayName, t)}
                  </span>
                  <span className="team-switch-name" title={candidate.displayName}>
                    {candidate.displayName}
                  </span>
                  {current && <Check size={14} aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {expanded && (
        <div id={panelId} className="team-sidebar-body">
          <div className="team-task-heading">
            <span>{t("teamConversations")}</span>
            <button
              type="button"
              className="team-icon-btn is-sm"
              title={t("teamSettings")}
              aria-label={t("openSettingsForTeam", team.displayName)}
              onClick={onOpenSettings}
            >
              <Settings size={14} />
            </button>
          </div>
          <div className="team-task-list">{children}</div>
        </div>
      )}
    </section>
  );
}

export function TeamInvitePanel({
  api,
  team,
  viewerRole,
  emailInvitesAvailable,
  memberCount,
  maxMembersPerTeam,
  autoGenerateDefaultLink = false,
  invitations,
  knownLinkUrls,
  onInvitationsChange,
  onKnownLinkUrl,
}: {
  readonly api: TeamWorkspaceApi;
  readonly team: TeamSummary;
  readonly viewerRole: TeamSummary["role"];
  readonly emailInvitesAvailable: boolean;
  readonly memberCount?: number;
  readonly maxMembersPerTeam?: number | null;
  readonly autoGenerateDefaultLink?: boolean;
  readonly invitations: readonly TeamInvitationDto[];
  readonly knownLinkUrls: ReadonlyMap<string, string>;
  readonly onInvitationsChange: (next: readonly TeamInvitationDto[]) => void;
  readonly onKnownLinkUrl: (inviteId: string, shareUrl: string) => void;
}) {
  const { t, text, locale } = useWorkspaceCopy();
  const [inviteTab, setInviteTab] = useState<"link" | "email">("link");
  const [linkRole, setLinkRole] = useState<TeamInviteRole>("member");
  const [emailInput, setEmailInput] = useState("");
  const [emailRole, setEmailRole] = useState<TeamInviteRole>("member");
  const [latestLink, setLatestLink] = useState<{
    readonly inviteId: string;
    readonly url: string;
    readonly role: TeamInviteRole;
    readonly expiresAt: string;
  }>();
  const [copiedId, setCopiedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message>();
  const [notice, setNotice] = useState<Message>();
  const autoGeneratedRef = useRef<string | undefined>(undefined);

  const canInviteAdmin = viewerRole === "owner";
  const isFull =
    maxMembersPerTeam !== undefined &&
    maxMembersPerTeam !== null &&
    memberCount !== undefined &&
    memberCount >= maxMembersPerTeam;

  useEffect(() => {
    if (!canInviteAdmin) {
      setLinkRole("member");
      setEmailRole("member");
    }
  }, [canInviteAdmin]);

  const { links: activeLinks, emails: activeEmails } = useMemo(
    () => activeInvitationsOf(invitations),
    [invitations],
  );

  const generateLink = useCallback(
    async (role: TeamInviteRole) => {
      if (api.createTeamLinkInvitation === undefined || isFull) return;
      setBusy(true);
      setError(undefined);
      setNotice(undefined);
      try {
        const result = await api.createTeamLinkInvitation(team.id, role);
        const existing = invitations.filter(
          (item) => item.id !== result.invitation.id && item.id !== result.replacedInvitationId,
        );
        onInvitationsChange([result.invitation, ...existing]);
        if (result.token) {
          const shareUrl = buildTeamInviteShareUrl(result.token);
          onKnownLinkUrl(result.invitation.id, shareUrl);
          setLatestLink({
            inviteId: result.invitation.id,
            url: shareUrl,
            role: result.invitation.role,
            expiresAt: result.invitation.expiresAt,
          });
        } else {
          setNotice(message("invitationLinkAlreadyGenerated"));
        }
      } catch (reason) {
        setError(teamErrorMessage(reason, message("generateInviteLinkError")));
      } finally {
        setBusy(false);
      }
    },
    [api, invitations, isFull, onInvitationsChange, onKnownLinkUrl, team.id],
  );

  useEffect(() => {
    if (!autoGenerateDefaultLink || isFull || api.createTeamLinkInvitation === undefined) return;
    if (autoGeneratedRef.current === team.id) return;
    autoGeneratedRef.current = team.id;
    void generateLink("member");
  }, [api.createTeamLinkInvitation, autoGenerateDefaultLink, generateLink, isFull, team.id]);

  const handleCopy = async (inviteId: string, url: string) => {
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedId(inviteId);
      setNotice(message("inviteLinkCopied"));
      window.setTimeout(() => {
        setCopiedId((current) => (current === inviteId ? undefined : current));
      }, 2000);
    } else {
      setError(message("clipboardNotAllowed"));
    }
  };

  const handleRevoke = async (inviteId: string) => {
    if (api.revokeTeamInvitation === undefined) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await api.revokeTeamInvitation(team.id, inviteId);
      onInvitationsChange(invitations.filter((item) => item.id !== inviteId));
      if (latestLink?.inviteId === inviteId) setLatestLink(undefined);
      setNotice(message("invitationRevoked"));
    } catch (reason) {
      setError(teamErrorMessage(reason, message("revokeInvitationError")));
    } finally {
      setBusy(false);
    }
  };

  const handleSendEmail = async (event: FormEvent) => {
    event.preventDefault();
    const email = emailInput.trim();
    if (!email || !emailInvitesAvailable || isFull || api.createTeamEmailInvitation === undefined) {
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const created = await api.createTeamEmailInvitation(team.id, {
        email,
        role: canInviteAdmin ? emailRole : "member",
      });
      onInvitationsChange([created, ...invitations.filter((item) => item.id !== created.id)]);
      setEmailInput("");
      setNotice(message("invitedEmail", created.maskedEmail));
    } catch (reason) {
      setError(teamErrorMessage(reason, message("emailInvitationError")));
    } finally {
      setBusy(false);
    }
  };

  const handleResendEmail = async (inviteId: string) => {
    if (api.resendTeamEmailInvitation === undefined || !emailInvitesAvailable || isFull) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const resent = await api.resendTeamEmailInvitation(team.id, inviteId);
      onInvitationsChange([
        resent,
        ...invitations.filter((item) => item.id !== inviteId && item.id !== resent.id),
      ]);
      setNotice(message("resentEmailInvitation", resent.maskedEmail));
    } catch (reason) {
      setError(teamErrorMessage(reason, message("resendInvitationError")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="team-invite-panel">
      {isFull && (
        <div className="team-callout is-warning" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <strong>{t("teamCapacity", memberCount, maxMembersPerTeam)}</strong>
            <p>{t("teamCapacityHint")}</p>
          </div>
        </div>
      )}

      {error !== undefined && (
        <div className="team-callout is-error" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <p>{text(error)}</p>
          </div>
        </div>
      )}

      {notice !== undefined && (
        <div className="team-callout is-success" role="status">
          <Check size={16} aria-hidden="true" />
          <div>
            <p>{text(notice)}</p>
          </div>
        </div>
      )}

      <div className="team-segment-tabs" role="tablist" aria-label={t("invitationMethod")}>
        <button
          type="button"
          role="tab"
          aria-selected={inviteTab === "link"}
          className={`team-segment-tab${inviteTab === "link" ? " is-active" : ""}`}
          onClick={() => setInviteTab("link")}
        >
          <Link2 size={14} aria-hidden="true" />
          {t("invitationLink")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={inviteTab === "email"}
          className={`team-segment-tab${inviteTab === "email" ? " is-active" : ""}`}
          onClick={() => setInviteTab("email")}
        >
          <Mail size={14} aria-hidden="true" />
          {t("emailInvitation")}
          {!emailInvitesAvailable && (
            <span className="team-badge is-neutral">{t("unavailable")}</span>
          )}
        </button>
      </div>

      {inviteTab === "link" ? (
        <div className="team-invite-box">
          <div className="team-invite-box-head">
            <div>
              <strong>{t("generateInvitationLink")}</strong>
              <p>{t("invitationLinkHint")}</p>
            </div>
            <div className="team-inline-controls">
              <select
                className="team-select"
                aria-label={t("linkInvitationRole")}
                value={canInviteAdmin ? linkRole : "member"}
                disabled={busy || isFull || !canInviteAdmin}
                onChange={(event) => setLinkRole(event.target.value as TeamInviteRole)}
              >
                <option value="member">{t("joinAsMember")}</option>
                {canInviteAdmin && <option value="admin">{t("joinAsAdmin")}</option>}
              </select>
              <button
                type="button"
                className="team-btn is-primary"
                disabled={busy || isFull || api.createTeamLinkInvitation === undefined}
                onClick={() => void generateLink(canInviteAdmin ? linkRole : "member")}
              >
                <Plus size={14} aria-hidden="true" />
                {busy ? t("generating") : t("generateLink")}
              </button>
            </div>
          </div>

          {!canInviteAdmin && <p className="team-muted-hint">{t("adminInviteRoleHint")}</p>}

          {latestLink !== undefined && (
            <section className="team-latest-link" aria-label={t("newlyGeneratedLink")}>
              <div className="team-latest-link-meta">
                <span className={teamRoleBadgeClass(latestLink.role)}>
                  {teamRoleLabel(latestLink.role, t)}
                </span>
                <span>
                  {t("invitationExpiryWithDuration", formatTeamDate(latestLink.expiresAt, locale))}
                </span>
              </div>
              <div className="team-link-row">
                <code className="team-link-code">{latestLink.url}</code>
                <button
                  type="button"
                  className="team-btn is-brand"
                  onClick={() => void handleCopy(latestLink.inviteId, latestLink.url)}
                >
                  {copiedId === latestLink.inviteId ? (
                    <>
                      <Check size={14} aria-hidden="true" />
                      {t("copiedWithSpace")}
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" />
                      {t("copyLinkWithSpace")}
                    </>
                  )}
                </button>
              </div>
            </section>
          )}

          {activeLinks.length === 0 ? (
            <div className="team-empty-box">{t("noActiveLinks")}</div>
          ) : (
            <section className="team-sub-list" aria-label={t("activeInvitationLinks")}>
              {activeLinks.map((lnk) => {
                const knownUrl = knownLinkUrls.get(lnk.id);
                return (
                  <div className="team-sub-row" key={lnk.id}>
                    <div className="team-sub-meta">
                      <div className="team-sub-title-row">
                        <span className={teamRoleBadgeClass(lnk.role)}>
                          {teamRoleLabel(lnk.role, t)}
                        </span>
                        <span className="team-muted-hint">
                          {t("invitationExpiry", formatTeamDate(lnk.expiresAt, locale))}
                        </span>
                      </div>
                      {knownUrl !== undefined ? (
                        <code className="team-link-code is-compact">{knownUrl}</code>
                      ) : (
                        <small className="team-muted-hint">{t("inviteLinkOneTimeHint")}</small>
                      )}
                    </div>
                    <div className="team-inline-controls">
                      {knownUrl !== undefined && (
                        <button
                          type="button"
                          className="team-btn is-sm"
                          onClick={() => void handleCopy(lnk.id, knownUrl)}
                        >
                          {copiedId === lnk.id ? t("copied") : t("copy")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="team-btn is-sm is-danger"
                        disabled={busy || api.revokeTeamInvitation === undefined}
                        onClick={() => void handleRevoke(lnk.id)}
                      >
                        {t("invalidate")}
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          )}
        </div>
      ) : emailInvitesAvailable ? (
        <div className="team-invite-box">
          <form className="team-email-form" onSubmit={(event) => void handleSendEmail(event)}>
            <label className="team-field">
              <span>{t("inviteeEmail")}</span>
              <input
                type="email"
                value={emailInput}
                disabled={busy || isFull}
                placeholder="colleague@qinghe-ops.cn"
                onChange={(event) => setEmailInput(event.target.value)}
              />
            </label>
            <label className="team-field">
              <span>{t("invitationRole")}</span>
              <select
                className="team-select"
                aria-label={t("emailInvitationRole")}
                value={canInviteAdmin ? emailRole : "member"}
                disabled={busy || isFull || !canInviteAdmin}
                onChange={(event) => setEmailRole(event.target.value as TeamInviteRole)}
              >
                <option value="member">{t("member")}</option>
                {canInviteAdmin && <option value="admin">{t("admin")}</option>}
              </select>
            </label>
            <button
              type="submit"
              className="team-btn is-primary"
              disabled={busy || isFull || emailInput.trim().length === 0}
            >
              <Send size={14} aria-hidden="true" />
              {busy ? t("sending") : t("sendInvitation")}
            </button>
          </form>
          <p className="team-muted-hint">{t("emailInvitationHint")}</p>

          {activeEmails.length > 0 && (
            <div className="team-sub-section">
              <span className="team-sub-heading">
                {t("pendingEmailInvitationCount", activeEmails.length)}
              </span>
              <section className="team-sub-list" aria-label={t("pendingEmailInvitations")}>
                {activeEmails.map((em) => (
                  <div className="team-sub-row" key={em.id}>
                    <div className="team-sub-meta">
                      <div className="team-sub-title-row">
                        <strong>{em.maskedEmail}</strong>
                        <span className={teamRoleBadgeClass(em.role)}>
                          {teamRoleLabel(em.role, t)}
                        </span>
                      </div>
                      <small className="team-muted-hint">
                        {t(
                          "emailInvitationSummary",
                          t(EMAIL_DELIVERY_LABELS[em.deliveryStatus]),
                          formatTeamDate(em.expiresAt, locale),
                        )}
                      </small>
                    </div>
                    <div className="team-inline-controls">
                      {api.resendTeamEmailInvitation !== undefined && (
                        <button
                          type="button"
                          className="team-btn is-sm"
                          disabled={busy || isFull}
                          onClick={() => void handleResendEmail(em.id)}
                        >
                          {t("resend")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="team-btn is-sm is-ghost"
                        disabled={busy || api.revokeTeamInvitation === undefined}
                        onClick={() => void handleRevoke(em.id)}
                      >
                        {t("revoke")}
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            </div>
          )}
        </div>
      ) : (
        <div className="team-invite-box">
          <div className="team-callout is-warning" role="status">
            <AlertTriangle size={16} aria-hidden="true" />
            <div>
              <strong>{t("emailInvitationsUnavailable")}</strong>
              <p>{t("emailInvitationSetupHint")}</p>
            </div>
          </div>

          <div className="team-email-form is-disabled">
            <label className="team-field">
              <span>{t("inviteeEmail")}</span>
              <input disabled placeholder={t("emailSetupRequired")} value="" readOnly />
            </label>
            <label className="team-field">
              <span>{t("invitationRole")}</span>
              <select className="team-select" disabled value="member">
                <option value="member">{t("member")}</option>
              </select>
            </label>
            <button type="button" className="team-btn is-primary" disabled>
              {t("sendInvitation")}
            </button>
          </div>

          <div className="team-disabled-footer">
            <span className="team-muted-hint">{t("invitationLinkAlternativeHint")}</span>
            <button type="button" className="team-btn is-sm" onClick={() => setInviteTab("link")}>
              <Link2 size={14} aria-hidden="true" />
              {t("switchToInvitationLink")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CreateTeamDialog({
  api,
  capabilities,
  onCreated,
  onFinish,
  onClose,
}: {
  readonly api: TeamWorkspaceApi;
  readonly capabilities?: TeamCapabilities;
  readonly onCreated: (team: TeamSummary) => void;
  readonly onFinish: (team: TeamSummary) => void;
  readonly onClose: () => void;
}) {
  const { t, text } = useWorkspaceCopy();
  const [step, setStep] = useState<1 | 2>(1);
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<Message>();
  const [blockedReason, setBlockedReason] = useState<
    "FEATURE_DISABLED" | "TEAM_CREATION_FORBIDDEN" | "TEAM_CREATION_LIMIT_REACHED" | undefined
  >(() => (capabilities?.creation.canCreate === false ? capabilities.creation.reason : undefined));
  const [createdTeam, setCreatedTeam] = useState<TeamSummary>();
  const [invitations, setInvitations] = useState<readonly TeamInvitationDto[]>([]);
  const [knownLinkUrls, setKnownLinkUrls] = useState<ReadonlyMap<string, string>>(() => new Map());

  useEffect(() => {
    if (step === 1 && capabilities?.creation.canCreate === false) {
      setBlockedReason(capabilities.creation.reason);
    }
  }, [capabilities, step]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const team = await api.createTeam(trimmed);
      setCreatedTeam(team);
      onCreated(team);
      setStep(2);
    } catch (reason) {
      if (
        reason instanceof ApiError &&
        (reason.code === "TEAM_CREATION_LIMIT_REACHED" ||
          reason.code === "TEAM_CREATION_FORBIDDEN" ||
          reason.code === "FEATURE_DISABLED")
      ) {
        setBlockedReason(reason.code);
      } else {
        setError(teamErrorMessage(reason, message("createTeamError")));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (step === 1 && blockedReason !== undefined) {
    const isLimit = blockedReason === "TEAM_CREATION_LIMIT_REACHED";
    const isDisabled = blockedReason === "FEATURE_DISABLED";
    const limitCount = capabilities?.limits.maxTeamsPerCreator;
    return (
      <div className="skill-center-backdrop">
        <section
          className="team-dialog is-compact"
          role="dialog"
          aria-modal="true"
          aria-label={t("createTeam")}
        >
          <header className="team-dialog-header">
            <div>
              <h2>
                {isLimit
                  ? t("createTeam")
                  : isDisabled
                    ? t("teamFeatureDisabled")
                    : t("teamCreationRestricted")}
              </h2>
              <p>
                {isLimit
                  ? t("accountTeamLimitReached")
                  : isDisabled
                    ? t("adminDisabledTeams")
                    : t("adminRestrictedTeamCreation")}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label={t("closeCreateTeam")}
            >
              <X size={18} />
            </button>
          </header>
          <div className="team-dialog-body">
            <div className={`team-callout ${isLimit ? "is-warning" : "is-neutral"}`}>
              {isLimit ? (
                <AlertTriangle size={16} aria-hidden="true" />
              ) : (
                <Lock size={16} aria-hidden="true" />
              )}
              <div>
                <strong>
                  {isLimit
                    ? limitCount !== undefined
                      ? t("teamCreationCap", limitCount)
                      : t("teamCreationLimit")
                    : isDisabled
                      ? t("teamsDisabled")
                      : t("restrictedTeamCreation")}
                </strong>
                <p>
                  {isLimit
                    ? t("teamLimitHint")
                    : isDisabled
                      ? t("enableTeamsHint")
                      : t("requestTeamCreationAccessHint")}
                </p>
              </div>
            </div>
          </div>
          <footer className="team-dialog-footer">
            <button type="button" className="team-btn is-primary" onClick={onClose}>
              {t("gotIt")}
            </button>
          </footer>
        </section>
      </div>
    );
  }

  return (
    <div className="skill-center-backdrop">
      <section
        className={`team-dialog${step === 1 ? " is-compact" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={step === 1 ? t("createTeam") : t("inviteMembers")}
      >
        {step === 1 ? (
          <>
            <header className="team-dialog-header">
              <div>
                <h2>{t("createTeam")}</h2>
                <p>{t("newTeamOwnerHint")}</p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={onClose}
                aria-label={t("closeCreateTeam")}
              >
                <X size={18} />
              </button>
            </header>
            <nav className="team-stepper" aria-label={t("teamCreationSteps")}>
              <span className="team-step is-active">
                <span className="team-step-num">1</span>
                {t("nameTeamWithSpace")}
              </span>
              <span className="team-step-line" aria-hidden="true" />
              <span className="team-step">
                <span className="team-step-num">2</span>
                {t("inviteMembersWithSpace")}
              </span>
            </nav>
            <form onSubmit={(event) => void handleCreate(event)}>
              <div className="team-dialog-body">
                {error !== undefined && (
                  <div className="team-callout is-error" role="alert">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <div>
                      <p>{text(error)}</p>
                    </div>
                  </div>
                )}
                <label className="team-field">
                  <span>{t("teamName")}</span>
                  <input
                    value={displayName}
                    maxLength={200}
                    placeholder={t("teamNameExample")}
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                  <small className="team-muted-hint">
                    {capabilities !== undefined
                      ? t("teamLimitAndRenameHint", capabilities.limits.maxTeamsPerCreator)
                      : t("teamRenameHint")}
                  </small>
                </label>
              </div>
              <footer className="team-dialog-footer">
                <button type="button" className="team-btn" onClick={onClose}>
                  {t("cancel")}
                </button>
                <button
                  type="submit"
                  className="team-btn is-primary"
                  disabled={!displayName.trim() || submitting}
                >
                  {submitting ? t("creatingTeam") : t("createAndInvite")}
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </footer>
            </form>
          </>
        ) : (
          createdTeam !== undefined && (
            <>
              <header className="team-dialog-header">
                <div className="team-dialog-header-main">
                  <span className="team-monogram is-lg" aria-hidden="true">
                    {teamMonogram(createdTeam.displayName, t)}
                  </span>
                  <div>
                    <h2>{t("teamCreated", createdTeam.displayName)}</h2>
                    <p>{t("inviteColleaguesHint")}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => onFinish(createdTeam)}
                  aria-label={t("closeInviteMembers")}
                >
                  <X size={18} />
                </button>
              </header>
              <nav className="team-stepper" aria-label={t("teamCreationSteps")}>
                <span className="team-step is-done">
                  <span className="team-step-num">
                    <Check size={12} aria-hidden="true" />
                  </span>
                  {t("nameTeamWithStep", " ")}
                </span>
                <span className="team-step-line" aria-hidden="true" />
                <span className="team-step is-active">
                  <span className="team-step-num">2</span>
                  {t("inviteMembersWithSpace")}
                </span>
              </nav>
              <div className="team-dialog-body">
                <TeamInvitePanel
                  api={api}
                  team={createdTeam}
                  viewerRole="owner"
                  emailInvitesAvailable={capabilities?.emailInvitesAvailable ?? false}
                  memberCount={1}
                  maxMembersPerTeam={capabilities?.limits.maxMembersPerTeam ?? null}
                  autoGenerateDefaultLink
                  invitations={invitations}
                  knownLinkUrls={knownLinkUrls}
                  onInvitationsChange={setInvitations}
                  onKnownLinkUrl={(inviteId, shareUrl) => {
                    setKnownLinkUrls((current) => new Map(current).set(inviteId, shareUrl));
                  }}
                />
              </div>
              <footer className="team-dialog-footer">
                <button
                  type="button"
                  className="team-btn is-ghost"
                  onClick={() => onFinish(createdTeam)}
                >
                  {t("skipInvitations")}
                </button>
                <button
                  type="button"
                  className="team-btn is-primary"
                  onClick={() => onFinish(createdTeam)}
                >
                  {t("finishAndOpenTeam", createdTeam.displayName)}
                </button>
              </footer>
            </>
          )
        )}
      </section>
    </div>
  );
}

export function TeamInviteDialog({
  api,
  team,
  emailInvitesAvailable,
  memberCount,
  maxMembersPerTeam,
  invitations,
  knownLinkUrls,
  onInvitationsChange,
  onKnownLinkUrl,
  onClose,
}: {
  readonly api: TeamWorkspaceApi;
  readonly team: TeamSummary;
  readonly emailInvitesAvailable: boolean;
  readonly memberCount: number;
  readonly maxMembersPerTeam: number | null;
  readonly invitations: readonly TeamInvitationDto[];
  readonly knownLinkUrls: ReadonlyMap<string, string>;
  readonly onInvitationsChange: (next: readonly TeamInvitationDto[]) => void;
  readonly onKnownLinkUrl: (inviteId: string, shareUrl: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = useWorkspaceCopy();
  const isFull = maxMembersPerTeam !== null && memberCount >= maxMembersPerTeam;
  return (
    <div className="skill-center-backdrop">
      <section
        className="team-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("inviteMembers")}
      >
        <header className="team-dialog-header">
          <div className="team-dialog-header-main">
            <span className="team-monogram is-lg" aria-hidden="true">
              {teamMonogram(team.displayName, t)}
            </span>
            <div>
              <h2>{t("inviteMembersToTeam", team.displayName)}</h2>
              <p>
                {maxMembersPerTeam !== null
                  ? isFull
                    ? t("currentMembersAtCapacity", memberCount, maxMembersPerTeam)
                    : t("currentMembersAndJoinHint", memberCount, maxMembersPerTeam)
                  : t("currentMemberCountAndJoinHint", memberCount)}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t("backToMembers")}
          >
            <X size={18} />
          </button>
        </header>
        <div className="team-dialog-body">
          <TeamInvitePanel
            api={api}
            team={team}
            viewerRole={team.role}
            emailInvitesAvailable={emailInvitesAvailable}
            memberCount={memberCount}
            maxMembersPerTeam={maxMembersPerTeam}
            invitations={invitations}
            knownLinkUrls={knownLinkUrls}
            onInvitationsChange={onInvitationsChange}
            onKnownLinkUrl={onKnownLinkUrl}
          />
        </div>
        <footer className="team-dialog-footer">
          <button type="button" className="team-btn" onClick={onClose}>
            {t("backToMembers")}
          </button>
        </footer>
      </section>
    </div>
  );
}

export type TeamSettingsTab = "members" | "preference" | "general";

export function TeamManagementDialog({
  api,
  team,
  currentUserId,
  capabilities,
  personalizationEnabled = true,
  onRenamed,
  onLeft,
  onDissolved,
  onClose,
}: {
  readonly api: TeamWorkspaceApi;
  readonly team: TeamSummary;
  readonly currentUserId?: string;
  readonly capabilities?: TeamCapabilities;
  readonly personalizationEnabled?: boolean;
  readonly onRenamed?: (updated: TeamSummary) => void;
  readonly onLeft?: () => void;
  readonly onDissolved: () => void;
  readonly onClose: () => void;
}) {
  const { t, text, locale } = useWorkspaceCopy();
  const { ask, dialog } = useActionDialog();
  const [activeTab, setActiveTab] = useState<TeamSettingsTab>("members");
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [members, setMembers] = useState<readonly TeamMember[]>([]);
  const [invitations, setInvitations] = useState<readonly TeamInvitationDto[]>([]);
  const [knownLinkUrls, setKnownLinkUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [copiedId, setCopiedId] = useState<string>();
  const [error, setError] = useState<Message>();
  const [preferenceConflict, setPreferenceConflict] = useState(false);
  const [notice, setNotice] = useState<Message & { readonly role?: TeamMember["role"] }>();
  const [loading, setLoading] = useState(true);
  const [personalization, setPersonalization] = useState<TeamPersonalization>();
  const [personalizationContent, setPersonalizationContent] = useState("");
  const [savingPersonalization, setSavingPersonalization] = useState(false);
  const [teamNameDraft, setTeamNameDraft] = useState(team.displayName);
  const [savingName, setSavingName] = useState(false);

  const canManage = team.role === "owner" || team.role === "admin";
  const isOwner = team.role === "owner";
  const maxMembersPerTeam = capabilities?.limits.maxMembersPerTeam ?? null;
  const emailInvitesAvailable = capabilities?.emailInvitesAvailable ?? false;

  useEffect(() => {
    setTeamNameDraft(team.displayName);
  }, [team.displayName]);

  useEffect(() => {
    if (!personalizationEnabled && activeTab === "preference") {
      setActiveTab("members");
    }
  }, [activeTab, personalizationEnabled]);

  const loadTeamData = useCallback(async () => {
    const personalizationRequest =
      personalizationEnabled && api.getTeamPersonalization !== undefined
        ? api.getTeamPersonalization(team.id).catch(() => undefined)
        : Promise.resolve(undefined);
    const invitationsRequest =
      canManage && api.listTeamInvitations !== undefined
        ? api
            .listTeamInvitations(team.id)
            .then((page) => page.items)
            .catch(() => [] as readonly TeamInvitationDto[])
        : Promise.resolve([] as readonly TeamInvitationDto[]);

    const [memberItems, setting, invitationItems] = await Promise.all([
      api.listTeamMembers(team.id),
      personalizationRequest,
      invitationsRequest,
    ]);
    return { memberItems, setting, invitationItems };
  }, [api, canManage, personalizationEnabled, team.id]);

  useEffect(() => {
    let stopped = false;
    setLoading(true);
    void loadTeamData()
      .then(({ memberItems, setting, invitationItems }) => {
        if (stopped) return;
        setMembers(memberItems);
        setInvitations(invitationItems);
        if (setting !== undefined) {
          setPersonalization(setting);
          setPersonalizationContent(setting.content);
        }
      })
      .catch((reason: unknown) => {
        if (!stopped) setError(teamErrorMessage(reason, message("loadTeamDetailsError")));
      })
      .finally(() => {
        if (!stopped) setLoading(false);
      });
    return () => {
      stopped = true;
    };
  }, [loadTeamData]);

  // 窗口重新聚焦时静默同步成员与邀请状态，无需手动刷新按钮。
  useEffect(() => {
    const syncOnFocus = () => {
      if (document.visibilityState === "hidden") return;
      void loadTeamData()
        .then(({ memberItems, invitationItems }) => {
          setMembers(memberItems);
          setInvitations(invitationItems);
        })
        .catch(() => undefined);
    };
    window.addEventListener("focus", syncOnFocus);
    document.addEventListener("visibilitychange", syncOnFocus);
    return () => {
      window.removeEventListener("focus", syncOnFocus);
      document.removeEventListener("visibilitychange", syncOnFocus);
    };
  }, [loadTeamData]);

  const ownerCount = members.filter((member) => member.role === "owner").length;
  const isSoleOwner = isOwner && ownerCount <= 1;
  const isFull = maxMembersPerTeam !== null && members.length >= maxMembersPerTeam;
  const memberLimitLabel =
    maxMembersPerTeam === null
      ? t("memberCount", members.length)
      : isFull
        ? t("membersAtCapacity", members.length, maxMembersPerTeam)
        : t("membersWithCapacity", members.length, maxMembersPerTeam);

  const { links: activeLinks, emails: activeEmails } = useMemo(
    () => activeInvitationsOf(invitations),
    [invitations],
  );

  const personalizationLimit = personalizationSize(personalizationContent);
  const personalizationTooLarge = isPersonalizationTooLarge(personalizationLimit);
  const personalizationUnchanged =
    personalization !== undefined && personalizationContent === personalization.content;

  const savePersonalization = async () => {
    if (
      personalization === undefined ||
      api.updateTeamPersonalization === undefined ||
      !personalization.canEdit ||
      personalizationTooLarge ||
      savingPersonalization
    ) {
      return;
    }
    setSavingPersonalization(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const value = await api.updateTeamPersonalization(team.id, {
        content: personalizationContent,
        expectedVersion: personalization.version,
      });
      setPersonalization(value);
      setPersonalizationContent(value.content);
      setPreferenceConflict(false);
      setNotice(message("teamPreferencesSaved"));
    } catch (reason) {
      const conflicted = reason instanceof ApiError && reason.status === 409;
      setPreferenceConflict(conflicted);
      setError(
        conflicted
          ? message("teamPreferencesConflict")
          : teamErrorMessage(reason, message("saveTeamPreferencesError")),
      );
    } finally {
      setSavingPersonalization(false);
    }
  };

  // 只在用户明确要求时用服务端内容覆盖当前输入。
  const reloadPersonalization = async () => {
    try {
      const value = await api.getTeamPersonalization?.(team.id);
      if (value === undefined) return;
      setPersonalization(value);
      setPersonalizationContent(value.content);
      setPreferenceConflict(false);
      setError(undefined);
    } catch (reason) {
      setError(teamErrorMessage(reason, message("loadTeamDetailsError")));
    }
  };

  const handleRename = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = teamNameDraft.trim();
    if (!canManage || !trimmed || trimmed === team.displayName || savingName) return;
    if (api.renameTeam === undefined) return;
    setSavingName(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const updated = await api.renameTeam(team.id, trimmed);
      onRenamed?.(updated);
      setNotice(message("teamNameUpdated"));
    } catch (reason) {
      setError(teamErrorMessage(reason, message("renameTeamError")));
    } finally {
      setSavingName(false);
    }
  };

  const handleLeave = async () => {
    if (isSoleOwner || api.leaveTeam === undefined) return;
    if (
      (await ask({
        title: message("leaveTeam"),
        description: message("leaveTeamConfirmation", team.displayName),
        confirmLabel: message("leaveTeam"),
        danger: true,
      })) === null
    ) {
      return;
    }
    setError(undefined);
    try {
      await api.leaveTeam(team.id);
      if (onLeft) onLeft();
      else onDissolved();
    } catch (reason) {
      setError(teamErrorMessage(reason, message("leaveTeamError")));
    }
  };

  const handleDissolve = async () => {
    if (!isOwner) return;
    if (
      (await ask({
        title: message("dissolveTeam"),
        description: message("dissolveTeamConfirmation", team.displayName),
        confirmLabel: message("dissolveTeam"),
        danger: true,
      })) === null
    ) {
      return;
    }
    setError(undefined);
    try {
      await api.dissolveTeam(team.id);
      onDissolved();
    } catch (reason) {
      setError(teamErrorMessage(reason, message("dissolveTeamError")));
    }
  };

  if (inviteModalOpen && canManage) {
    return (
      <TeamInviteDialog
        api={api}
        team={team}
        emailInvitesAvailable={emailInvitesAvailable}
        memberCount={members.length}
        maxMembersPerTeam={maxMembersPerTeam}
        invitations={invitations}
        knownLinkUrls={knownLinkUrls}
        onInvitationsChange={setInvitations}
        onKnownLinkUrl={(inviteId, shareUrl) => {
          setKnownLinkUrls((current) => new Map(current).set(inviteId, shareUrl));
        }}
        onClose={() => setInviteModalOpen(false)}
      />
    );
  }

  return (
    <div className="skill-center-backdrop">
      {dialog}
      <section
        className="team-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("teamSettings")}
      >
        <header className="team-dialog-header">
          <div className="team-dialog-header-main">
            <span className="team-monogram is-lg" aria-hidden="true">
              {teamMonogram(team.displayName, t)}
            </span>
            <div>
              <h2>{team.displayName}</h2>
              <p>{t("currentTeamIdentity", teamRoleLabel(team.role, t), memberLimitLabel)}</p>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t("closeTeamSettings")}
          >
            <X size={18} />
          </button>
        </header>

        <div className="team-dialog-tabs" role="tablist" aria-label={t("teamSettingsSections")}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "members"}
            className={`team-dialog-tab${activeTab === "members" ? " is-active" : ""}`}
            onClick={() => setActiveTab("members")}
          >
            {t("membersWithSpace")}
            <span className="team-badge is-neutral">{members.length}</span>
          </button>
          {personalizationEnabled && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "preference"}
              className={`team-dialog-tab${activeTab === "preference" ? " is-active" : ""}`}
              onClick={() => setActiveTab("preference")}
            >
              {t("teamPreferences")}
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "general"}
            className={`team-dialog-tab${activeTab === "general" ? " is-active" : ""}`}
            onClick={() => setActiveTab("general")}
          >
            {t("settings")}
          </button>
        </div>

        <div className="team-dialog-body">
          {error !== undefined && (
            <div className="team-callout is-error" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <p>{text(error)}</p>
              </div>
            </div>
          )}
          {notice !== undefined && (
            <div className="team-callout is-success" role="status">
              <Check size={16} aria-hidden="true" />
              <div>
                <p>
                  {notice.role === undefined
                    ? text(notice)
                    : t(notice.key, ...(notice.args ?? []), teamRoleLabel(notice.role, t))}
                </p>
              </div>
            </div>
          )}

          {activeTab === "members" && (
            <div className="team-tab-stack">
              <div className="team-members-toolbar">
                <div className="team-members-count">
                  <strong>{memberLimitLabel}</strong>
                  <span className="team-muted-hint">{t("memberListLiveHint")}</span>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    className="team-btn is-primary"
                    disabled={isFull}
                    onClick={() => setInviteModalOpen(true)}
                  >
                    <UserPlus size={14} aria-hidden="true" />
                    {isFull ? t("teamFullCannotInvite") : t("inviteMembers")}
                  </button>
                ) : (
                  <span className="team-muted-hint">{t("teamManageRoleHint")}</span>
                )}
              </div>

              {canManage && isFull && (
                <div className="team-callout is-warning" role="status">
                  <Users size={16} aria-hidden="true" />
                  <div>
                    <strong>{t("teamCapacity", members.length, maxMembersPerTeam)}</strong>
                    <p>{t("freeTeamCapacityHint")}</p>
                  </div>
                </div>
              )}

              <section className="team-member-list" aria-label={t("teamMemberList")}>
                {loading ? (
                  <p className="team-muted-hint">{t("loadingTeamMembers")}</p>
                ) : members.length === 0 ? (
                  <p className="team-muted-hint">{t("noTeamMembers")}</p>
                ) : (
                  members.map((member) => {
                    const name = memberDisplayName(member, t);
                    const isSelf = currentUserId !== undefined && member.userId === currentUserId;
                    const canEditRole =
                      (isOwner && !(isSelf && isSoleOwner)) ||
                      (team.role === "admin" && member.role === "member");
                    const canRemove =
                      !isSelf && (isOwner || (team.role === "admin" && member.role === "member"));
                    return (
                      <article
                        className="team-member-row"
                        key={member.membershipId || member.userId}
                      >
                        <MemberAvatar
                          userId={member.userId}
                          displayName={name}
                          avatarRef={member.avatarRef}
                        />
                        <div className="team-member-info">
                          <div className="team-member-name-row">
                            <strong>{name}</strong>
                            {isSelf && <span className="team-badge is-neutral">{t("me")}</span>}
                          </div>
                          <span className="team-member-email">
                            {member.email?.trim() ? member.email.trim() : t("noLinkedEmail")}
                          </span>
                        </div>
                        <div className="team-member-actions">
                          {canEditRole ? (
                            <select
                              className="team-select"
                              aria-label={t("changeMemberRole", name)}
                              value={member.role}
                              onChange={(event) => {
                                const nextRole = event.target.value as TeamMember["role"];
                                setError(undefined);
                                void api
                                  .changeTeamMemberRole(team.id, member.userId, nextRole)
                                  .then((updated) => {
                                    setMembers((current) =>
                                      current.map((item) =>
                                        item.userId === updated.userId
                                          ? { ...item, ...updated }
                                          : item,
                                      ),
                                    );
                                    setNotice({
                                      ...message("memberRoleUpdated", name),
                                      role: nextRole,
                                    });
                                  })
                                  .catch((reason: unknown) =>
                                    setError(
                                      teamErrorMessage(reason, message("changeMemberRoleError")),
                                    ),
                                  );
                              }}
                            >
                              <option value="owner" disabled={!isOwner}>
                                {t("owner")}
                              </option>
                              <option value="admin">{t("admin")}</option>
                              <option value="member">{t("member")}</option>
                            </select>
                          ) : (
                            <span className={teamRoleBadgeClass(member.role)}>
                              {teamRoleLabel(member.role, t)}
                            </span>
                          )}
                          {canRemove && (
                            <button
                              type="button"
                              className="team-btn is-sm is-ghost"
                              onClick={async () => {
                                if (
                                  (await ask({
                                    title: message("removeTeamMember"),
                                    description: message(
                                      "removeTeamMemberConfirmation",
                                      name,
                                      team.displayName,
                                    ),
                                    confirmLabel: message("remove"),
                                    danger: true,
                                  })) === null
                                ) {
                                  return;
                                }
                                setError(undefined);
                                void api
                                  .removeTeamMember(team.id, member.userId)
                                  .then(() => {
                                    setMembers((current) =>
                                      current.filter((item) => item.userId !== member.userId),
                                    );
                                    setNotice(message("memberRemoved", name));
                                  })
                                  .catch((reason: unknown) =>
                                    setError(
                                      teamErrorMessage(reason, message("removeTeamMemberError")),
                                    ),
                                  );
                              }}
                            >
                              {t("remove")}
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
                )}
              </section>

              {canManage && (activeLinks.length > 0 || activeEmails.length > 0) && (
                <div className="team-sub-section">
                  <div className="team-sub-header">
                    <span className="team-sub-heading">
                      {t(
                        "activeInvitationSummary",
                        t("activeLinkCount", activeLinks.length),
                        t("activeEmailCount", activeEmails.length),
                      )}
                    </span>
                    <button
                      type="button"
                      className="team-btn is-sm is-ghost"
                      onClick={() => setInviteModalOpen(true)}
                    >
                      {t("manageAllInvitations")}
                      <ArrowRight size={13} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="team-sub-list">
                    {activeLinks.slice(0, 1).map((lnk) => {
                      const knownUrl = knownLinkUrls.get(lnk.id);
                      return (
                        <div className="team-sub-row" key={lnk.id}>
                          <div className="team-sub-meta">
                            <div className="team-sub-title-row">
                              <Link2 size={13} aria-hidden="true" />
                              <strong>
                                {t("inviteLinkRoleSummary", teamRoleLabel(lnk.role, t))}
                              </strong>
                            </div>
                            <small className="team-muted-hint">
                              {t("invitationExpiry", formatTeamDate(lnk.expiresAt, locale))}
                            </small>
                          </div>
                          <div className="team-inline-controls">
                            {knownUrl !== undefined && (
                              <button
                                type="button"
                                className="team-btn is-sm"
                                onClick={() => {
                                  void copyToClipboard(knownUrl).then((ok) => {
                                    if (ok) {
                                      setCopiedId(lnk.id);
                                      window.setTimeout(() => setCopiedId(undefined), 2000);
                                    }
                                  });
                                }}
                              >
                                {copiedId === lnk.id ? t("copied") : t("copy")}
                              </button>
                            )}
                            {api.revokeTeamInvitation !== undefined && (
                              <button
                                type="button"
                                className="team-btn is-sm is-danger"
                                onClick={() => {
                                  void api
                                    .revokeTeamInvitation?.(team.id, lnk.id)
                                    .then(() => {
                                      setInvitations((current) =>
                                        current.filter((item) => item.id !== lnk.id),
                                      );
                                      setNotice(message("inviteLinkRevoked"));
                                    })
                                    .catch((reason: unknown) =>
                                      setError(
                                        teamErrorMessage(reason, message("revokeInviteLinkError")),
                                      ),
                                    );
                                }}
                              >
                                {t("invalidate")}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {activeEmails.slice(0, 1).map((em) => (
                      <div className="team-sub-row" key={em.id}>
                        <div className="team-sub-meta">
                          <div className="team-sub-title-row">
                            <Mail size={13} aria-hidden="true" />
                            <strong>
                              {em.maskedEmail} · {teamRoleLabel(em.role, t)}
                            </strong>
                          </div>
                          <small className="team-muted-hint">
                            {t(
                              "emailInvitationSummary",
                              t(EMAIL_DELIVERY_LABELS[em.deliveryStatus]),
                              formatTeamDate(em.expiresAt, locale),
                            )}
                          </small>
                        </div>
                        {api.revokeTeamInvitation !== undefined && (
                          <button
                            type="button"
                            className="team-btn is-sm is-ghost"
                            onClick={() => {
                              void api
                                .revokeTeamInvitation?.(team.id, em.id)
                                .then(() => {
                                  setInvitations((current) =>
                                    current.filter((item) => item.id !== em.id),
                                  );
                                  setNotice(message("emailInvitationRevoked"));
                                })
                                .catch((reason: unknown) =>
                                  setError(
                                    teamErrorMessage(reason, message("revokeEmailInvitationError")),
                                  ),
                                );
                            }}
                          >
                            {t("revoke")}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === "preference" && personalizationEnabled && (
            <div className="team-tab-stack">
              <section
                className="team-preference-section"
                aria-labelledby="team-preference-heading"
              >
                <div>
                  <h3 id="team-preference-heading">{t("teamPreferences")}</h3>
                  <p className="team-muted-hint">{t("teamPreferencesDescription")}</p>
                </div>
                <textarea
                  rows={7}
                  value={personalizationContent}
                  readOnly={personalization !== undefined && !personalization.canEdit}
                  placeholder={t("teamPreferencesPlaceholder")}
                  onChange={(event) => setPersonalizationContent(event.target.value)}
                />
                <div className="team-preference-actions">
                  <small className={personalizationTooLarge ? "invalid" : undefined}>
                    {t(
                      "characterCountLimit",
                      personalizationLimit.characters,
                      PERSONALIZATION_MAX_CHARACTERS,
                    )}
                  </small>
                  {preferenceConflict && (
                    <button
                      type="button"
                      className="team-btn"
                      onClick={() => void reloadPersonalization()}
                    >
                      {t("personalizationReload")}
                    </button>
                  )}
                  {personalization?.canEdit ? (
                    <button
                      type="button"
                      className="team-btn is-primary"
                      disabled={
                        savingPersonalization || personalizationTooLarge || personalizationUnchanged
                      }
                      onClick={() => void savePersonalization()}
                    >
                      {savingPersonalization ? t("saving") : t("saveTeamPreferences")}
                    </button>
                  ) : (
                    <small className="team-muted-hint">{t("teamPreferencesRoleHint")}</small>
                  )}
                </div>
              </section>
            </div>
          )}

          {activeTab === "general" && (
            <div className="team-tab-stack">
              <form className="team-invite-box" onSubmit={(event) => void handleRename(event)}>
                <label className="team-field">
                  <span>{t("teamName")}</span>
                  <div className="team-rename-row">
                    <input
                      value={teamNameDraft}
                      maxLength={200}
                      disabled={!canManage || savingName || api.renameTeam === undefined}
                      onChange={(event) => setTeamNameDraft(event.target.value)}
                    />
                    {canManage && api.renameTeam !== undefined && (
                      <button
                        type="submit"
                        className="team-btn is-primary"
                        disabled={
                          savingName ||
                          teamNameDraft.trim().length === 0 ||
                          teamNameDraft.trim() === team.displayName
                        }
                      >
                        {savingName ? t("saving") : t("saveTeamName")}
                      </button>
                    )}
                  </div>
                  <small className="team-muted-hint">
                    {canManage ? t("teamRenameSyncHint") : t("renameTeamRoleHint")}
                  </small>
                </label>
              </form>

              <section className="team-danger-zone" aria-label={t("dangerZone")}>
                <span className="team-danger-title">{t("dangerZone")}</span>

                {api.leaveTeam !== undefined && (
                  <div className="team-danger-row">
                    <div>
                      <strong>{t("leaveTeam")}</strong>
                      <p>{isSoleOwner ? t("soleOwnerHint") : t("leavingTeamHint")}</p>
                    </div>
                    <button
                      type="button"
                      className="team-btn is-danger"
                      disabled={isSoleOwner}
                      onClick={() => void handleLeave()}
                    >
                      {t("leaveTeam")}
                    </button>
                  </div>
                )}

                {isOwner && (
                  <div className="team-danger-row">
                    <div>
                      <strong>{t("dissolveTeam")}</strong>
                      <p>{t("dissolvingTeamHint", team.displayName)}</p>
                    </div>
                    <button
                      type="button"
                      className="team-btn is-danger"
                      onClick={() => void handleDissolve()}
                    >
                      {t("dissolveTeam")}
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
