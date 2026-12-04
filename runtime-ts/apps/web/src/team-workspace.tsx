import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  Link2,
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
import { personalizationSize } from "./personalization.js";
import { buildTeamInviteShareUrl } from "./site-route.js";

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
  ): Promise<CreateTeamLinkInvitationResult>;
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

const TEAM_ROLE_LABELS: Readonly<Record<TeamSummary["role"], string>> = Object.freeze({
  owner: "负责人",
  admin: "管理员",
  member: "成员",
});

const EMAIL_DELIVERY_LABELS: Readonly<Record<TeamEmailInvitationDto["deliveryStatus"], string>> =
  Object.freeze({
    queued: "排队发送中",
    sending: "正在发送",
    sent: "已发送",
    failed: "发送失败",
    unknown: "投递状态待确认",
  });

export function teamRoleLabel(role: TeamSummary["role"]): string {
  return TEAM_ROLE_LABELS[role];
}

export function teamRoleBadgeClass(role: TeamSummary["role"]): string {
  if (role === "owner") return "team-badge is-owner";
  if (role === "admin") return "team-badge is-admin";
  return "team-badge is-member";
}

export function teamMonogram(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : "团";
}

/** 成员展示名只使用姓名或邮箱前缀，绝不向用户回显内部 userId。 */
export function memberDisplayName(member: Pick<TeamMember, "displayName" | "email">): string {
  const name = member.displayName?.trim();
  if (name) return name;
  const email = member.email?.trim();
  if (email) {
    const local = email.split("@")[0]?.trim();
    if (local) return local;
    return email;
  }
  return "未命名成员";
}

function avatarToneIndex(seed: string): number {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) % 6;
  return (Math.abs(hash) % 6) + 1;
}

function isSafeAvatarRef(avatarRef: string | null | undefined): avatarRef is string {
  if (!avatarRef) return false;
  const trimmed = avatarRef.trim();
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  );
}

export function MemberAvatar({
  displayName,
  avatarRef,
  size = "md",
}: {
  readonly displayName: string;
  readonly avatarRef?: string | null | undefined;
  readonly size?: "sm" | "md" | "lg";
}) {
  const [failedAvatarRef, setFailedAvatarRef] = useState<string>();
  const tone = avatarToneIndex(displayName);
  const sizeClass = size === "md" ? "" : ` is-${size}`;
  if (isSafeAvatarRef(avatarRef) && failedAvatarRef !== avatarRef) {
    return (
      <span className={`team-avatar is-tone-${tone}${sizeClass}`}>
        <img src={avatarRef} alt={displayName} onError={() => setFailedAvatarRef(avatarRef)} />
      </span>
    );
  }
  return (
    <span className={`team-avatar is-tone-${tone}${sizeClass}`} aria-hidden="true">
      {teamMonogram(displayName)}
    </span>
  );
}

export function formatTeamDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function teamErrorMessage(reason: unknown, fallback: string): string {
  if (!(reason instanceof ApiError)) return fallback;
  switch (reason.code) {
    case "FEATURE_DISABLED":
      return "团队功能当前未开启，请联系管理员。";
    case "TEAM_CREATION_FORBIDDEN":
      return "当前仅指定用户可创建团队，你仍可通过邀请加入已有团队。";
    case "TEAM_CREATION_LIMIT_REACHED":
      return "已达到每人最多创建团队数量上限，可先解散不再使用的团队后再新建。";
    case "TEAM_MEMBER_LIMIT_REACHED":
      return "团队成员数量已达上限，暂时无法邀请或加入新成员。";
    case "TEAM_LAST_OWNER":
      return "你是当前唯一的负责人，请先指定其他负责人，或改为解散团队。";
    case "TEAM_EMAIL_INVITES_UNAVAILABLE":
      return "发信服务尚未配置或暂不可用，请改用邀请链接或联系管理员配置 SMTP。";
    case "TEAM_INVITATION_EXPIRED":
      return "该邀请已超过 7 天有效期，请重新发起邀请。";
    case "TEAM_INVITATION_REVOKED":
      return "该邀请已被撤销或作废。";
    case "RATE_LIMITED":
      return "操作过于频繁，请稍后再试。";
    default:
      // 未知或基础设施错误统一使用本地兜底文案，不透出服务端内部错误信息。
      return fallback;
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 侧栏当前团队区块：按定稿约束不在侧栏展开「我的团队」列表，
 * 团队列表与切换统一收口在侧栏底部的用户名栏（账号菜单）中，此处只展示当前团队的对话。
 */
export function TeamSidebarSection({
  team,
  taskCount,
  onOpenSettings,
  onNewTeamThread,
  children,
}: {
  readonly team: TeamSummary;
  readonly taskCount: number;
  readonly onOpenSettings: () => void;
  readonly onNewTeamThread: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <section className="team-sidebar-section" aria-label={`当前团队：${team.displayName}`}>
      <div className="team-sidebar-header">
        <div className="team-sidebar-identity">
          <span className="team-monogram" aria-hidden="true">
            {teamMonogram(team.displayName)}
          </span>
          <div className="team-sidebar-copy">
            <strong title={team.displayName}>{team.displayName}</strong>
            <span className={teamRoleBadgeClass(team.role)}>{teamRoleLabel(team.role)}</span>
          </div>
        </div>
        <div className="team-sidebar-actions">
          <button
            type="button"
            className="team-icon-btn"
            title="团队设置"
            aria-label={`打开「${team.displayName}」团队设置`}
            onClick={onOpenSettings}
          >
            <Settings size={15} />
          </button>
          <button
            type="button"
            className="team-icon-btn"
            title="新建团队对话"
            aria-label={`在「${team.displayName}」新建对话`}
            onClick={onNewTeamThread}
          >
            <Plus size={15} />
          </button>
        </div>
      </div>
      <div className="team-task-heading">
        <span>团队对话</span>
        <span>{taskCount}</span>
      </div>
      <div className="team-task-list">{children}</div>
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
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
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

  const activeLinks = useMemo(
    () =>
      invitations.filter(
        (item): item is Extract<TeamInvitationDto, { kind: "link" }> =>
          item.kind === "link" && item.status === "active",
      ),
    [invitations],
  );
  const activeEmails = useMemo(
    () =>
      invitations.filter(
        (item): item is TeamEmailInvitationDto => item.kind === "email" && item.status === "active",
      ),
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
        const existing = invitations.filter((item) => item.id !== result.invitation.id);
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
          setNotice("链接已生成，如无法读取原链接请作废后重新生成。");
        }
      } catch (reason) {
        setError(teamErrorMessage(reason, "生成邀请链接失败，请重试。"));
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
      setNotice("邀请链接已复制到剪贴板。");
      window.setTimeout(() => {
        setCopiedId((current) => (current === inviteId ? undefined : current));
      }, 2000);
    } else {
      setError("浏览器未授予剪贴板权限，请手动复制链接。");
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
      setNotice("邀请已作废。");
    } catch (reason) {
      setError(teamErrorMessage(reason, "撤销邀请失败，请重试。"));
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
      setNotice(`已向 ${created.maskedEmail} 发起团队邀请。`);
    } catch (reason) {
      setError(teamErrorMessage(reason, "发送邮箱邀请失败，请重试。"));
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
      setNotice(`已重新向 ${resent.maskedEmail} 发送邀请。`);
    } catch (reason) {
      setError(teamErrorMessage(reason, "重发邮箱邀请失败，请重试。"));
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
            <strong>
              团队成员已达上限（{memberCount} / {maxMembersPerTeam}）
            </strong>
            <p>
              已达到管理员设置的单团队成员上限，暂时无法发出新邀请；已有邀请链接也无法继续加入。
            </p>
          </div>
        </div>
      )}

      {error !== undefined && (
        <div className="team-callout is-error" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            <p>{error}</p>
          </div>
        </div>
      )}

      {notice !== undefined && (
        <div className="team-callout is-success" role="status">
          <Check size={16} aria-hidden="true" />
          <div>
            <p>{notice}</p>
          </div>
        </div>
      )}

      <div className="team-segment-tabs" role="tablist" aria-label="邀请方式">
        <button
          type="button"
          role="tab"
          aria-selected={inviteTab === "link"}
          className={`team-segment-tab${inviteTab === "link" ? " is-active" : ""}`}
          onClick={() => setInviteTab("link")}
        >
          <Link2 size={14} aria-hidden="true" />
          邀请链接
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={inviteTab === "email"}
          className={`team-segment-tab${inviteTab === "email" ? " is-active" : ""}`}
          onClick={() => setInviteTab("email")}
        >
          <Mail size={14} aria-hidden="true" />
          邮箱邀请
          {!emailInvitesAvailable && <span className="team-badge is-neutral">不可用</span>}
        </button>
      </div>

      {inviteTab === "link" ? (
        <div className="team-invite-box">
          <div className="team-invite-box-head">
            <div>
              <strong>生成邀请链接</strong>
              <p>有效期固定为 7 天，7 天内可多人使用，可随时作废；通过链接加入无需审批。</p>
            </div>
            <div className="team-inline-controls">
              <select
                className="team-select"
                aria-label="邀请链接加入角色"
                value={canInviteAdmin ? linkRole : "member"}
                disabled={busy || isFull || !canInviteAdmin}
                onChange={(event) => setLinkRole(event.target.value as TeamInviteRole)}
              >
                <option value="member">加入后为：成员</option>
                {canInviteAdmin && <option value="admin">加入后为：管理员</option>}
              </select>
              <button
                type="button"
                className="team-btn is-primary"
                disabled={busy || isFull || api.createTeamLinkInvitation === undefined}
                onClick={() => void generateLink(canInviteAdmin ? linkRole : "member")}
              >
                <Plus size={14} aria-hidden="true" />
                {busy ? "生成中…" : "生成链接"}
              </button>
            </div>
          </div>

          {!canInviteAdmin && (
            <p className="team-muted-hint">
              管理员仅可邀请普通成员；如需邀请管理员请联系团队负责人。
            </p>
          )}

          {latestLink !== undefined && (
            <section className="team-latest-link" aria-label="新生成的邀请链接">
              <div className="team-latest-link-meta">
                <span className={teamRoleBadgeClass(latestLink.role)}>
                  {teamRoleLabel(latestLink.role)}
                </span>
                <span>有效期至 {formatTeamDate(latestLink.expiresAt)} · 7 天有效</span>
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
                      <Check size={14} aria-hidden="true" /> 已复制
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" /> 复制链接
                    </>
                  )}
                </button>
              </div>
            </section>
          )}

          {activeLinks.length === 0 ? (
            <div className="team-empty-box">
              当前没有生效中的邀请链接，点击上方「生成链接」即可创建。
            </div>
          ) : (
            <section className="team-sub-list" aria-label="生效中的邀请链接">
              {activeLinks.map((lnk) => {
                const knownUrl = knownLinkUrls.get(lnk.id);
                return (
                  <div className="team-sub-row" key={lnk.id}>
                    <div className="team-sub-meta">
                      <div className="team-sub-title-row">
                        <span className={teamRoleBadgeClass(lnk.role)}>
                          {teamRoleLabel(lnk.role)}
                        </span>
                        <span className="team-muted-hint">
                          有效期至 {formatTeamDate(lnk.expiresAt)}
                        </span>
                      </div>
                      {knownUrl !== undefined ? (
                        <code className="team-link-code is-compact">{knownUrl}</code>
                      ) : (
                        <small className="team-muted-hint">
                          邀请链接仅在首次生成时展示；如需分享请作废后重新生成。
                        </small>
                      )}
                    </div>
                    <div className="team-inline-controls">
                      {knownUrl !== undefined && (
                        <button
                          type="button"
                          className="team-btn is-sm"
                          onClick={() => void handleCopy(lnk.id, knownUrl)}
                        >
                          {copiedId === lnk.id ? "已复制" : "复制"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="team-btn is-sm is-danger"
                        disabled={busy || api.revokeTeamInvitation === undefined}
                        onClick={() => void handleRevoke(lnk.id)}
                      >
                        作废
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
              <span>受邀人邮箱</span>
              <input
                type="email"
                value={emailInput}
                disabled={busy || isFull}
                placeholder="colleague@qinghe-ops.cn"
                onChange={(event) => setEmailInput(event.target.value)}
              />
            </label>
            <label className="team-field">
              <span>加入角色</span>
              <select
                className="team-select"
                aria-label="邮箱邀请加入角色"
                value={canInviteAdmin ? emailRole : "member"}
                disabled={busy || isFull || !canInviteAdmin}
                onChange={(event) => setEmailRole(event.target.value as TeamInviteRole)}
              >
                <option value="member">成员</option>
                {canInviteAdmin && <option value="admin">管理员</option>}
              </select>
            </label>
            <button
              type="submit"
              className="team-btn is-primary"
              disabled={busy || isFull || emailInput.trim().length === 0}
            >
              <Send size={14} aria-hidden="true" />
              {busy ? "发送中…" : "发送邀请"}
            </button>
          </form>
          <p className="team-muted-hint">
            对方已是用户时，登录后会直接看到待处理邀请；尚未注册时将收到附带 7
            天有效邀请链接的邮件。
          </p>

          {activeEmails.length > 0 && (
            <div className="team-sub-section">
              <span className="team-sub-heading">待处理的邮箱邀请（{activeEmails.length}）</span>
              <section className="team-sub-list" aria-label="待处理的邮箱邀请">
                {activeEmails.map((em) => (
                  <div className="team-sub-row" key={em.id}>
                    <div className="team-sub-meta">
                      <div className="team-sub-title-row">
                        <strong>{em.maskedEmail}</strong>
                        <span className={teamRoleBadgeClass(em.role)}>
                          {teamRoleLabel(em.role)}
                        </span>
                      </div>
                      <small className="team-muted-hint">
                        {EMAIL_DELIVERY_LABELS[em.deliveryStatus]} · 有效期至{" "}
                        {formatTeamDate(em.expiresAt)}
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
                          重发
                        </button>
                      )}
                      <button
                        type="button"
                        className="team-btn is-sm is-ghost"
                        disabled={busy || api.revokeTeamInvitation === undefined}
                        onClick={() => void handleRevoke(em.id)}
                      >
                        撤销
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
              <strong>邮箱邀请当前不可用</strong>
              <p>
                发信服务尚未配置，无法发送邀请邮件。请联系管理员在后台「用户端 →
                账号方式」完成发信邮箱与 SMTP 配置，或改用「邀请链接」邀请成员。
              </p>
            </div>
          </div>

          <div className="team-email-form is-disabled">
            <label className="team-field">
              <span>受邀人邮箱</span>
              <input disabled placeholder="需先配置发信服务" value="" readOnly />
            </label>
            <label className="team-field">
              <span>加入角色</span>
              <select className="team-select" disabled value="member">
                <option value="member">成员</option>
              </select>
            </label>
            <button type="button" className="team-btn is-primary" disabled>
              发送邀请
            </button>
          </div>

          <div className="team-disabled-footer">
            <span className="team-muted-hint">
              邀请链接不依赖发信服务，可直接生成并分享给同事。
            </span>
            <button type="button" className="team-btn is-sm" onClick={() => setInviteTab("link")}>
              <Link2 size={14} aria-hidden="true" />
              切换到邀请链接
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
  const [step, setStep] = useState<1 | 2>(1);
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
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
        setError(teamErrorMessage(reason, "创建团队失败，请稍后重试。"));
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
          aria-label="创建团队"
        >
          <header className="team-dialog-header">
            <div>
              <h2>{isLimit ? "创建团队" : isDisabled ? "团队功能未开启" : "暂无创建团队权限"}</h2>
              <p>
                {isLimit
                  ? "已达到当前账号的创建数量上限"
                  : isDisabled
                    ? "管理员已关闭团队协作功能"
                    : "管理员已限制团队创建范围"}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label="关闭创建团队"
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
                      ? `最多只能创建 ${limitCount} 个团队`
                      : "已达创建团队数量上限"
                    : isDisabled
                      ? "团队功能当前未开启"
                      : "当前仅指定用户可创建团队"}
                </strong>
                <p>
                  {isLimit
                    ? "你可以先在不再使用的团队「设置」中解散团队，再创建新团队；这不影响你通过邀请加入其他团队。"
                    : isDisabled
                      ? "请联系管理员在后台开启团队功能后再试。"
                      : "如果你需要创建新团队，请联系管理员在后台「用户端 → 功能 → 团队」中为你开通创建权限；你仍可直接通过同事发送的邀请加入已有团队。"}
                </p>
              </div>
            </div>
          </div>
          <footer className="team-dialog-footer">
            <button type="button" className="team-btn is-primary" onClick={onClose}>
              我知道了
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
        aria-label={step === 1 ? "创建团队" : "邀请成员"}
      >
        {step === 1 ? (
          <>
            <header className="team-dialog-header">
              <div>
                <h2>创建团队</h2>
                <p>创建后你会成为团队负责人，并可立即邀请同事加入</p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={onClose}
                aria-label="关闭创建团队"
              >
                <X size={18} />
              </button>
            </header>
            <nav className="team-stepper" aria-label="创建步骤">
              <span className="team-step is-active">
                <span className="team-step-num">1</span> 命名团队
              </span>
              <span className="team-step-line" aria-hidden="true" />
              <span className="team-step">
                <span className="team-step-num">2</span> 邀请成员
              </span>
            </nav>
            <form onSubmit={(event) => void handleCreate(event)}>
              <div className="team-dialog-body">
                {error !== undefined && (
                  <div className="team-callout is-error" role="alert">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <div>
                      <p>{error}</p>
                    </div>
                  </div>
                )}
                <label className="team-field">
                  <span>团队名称</span>
                  <input
                    value={displayName}
                    maxLength={200}
                    placeholder="例如：华南零售渠道组"
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                  <small className="team-muted-hint">
                    {capabilities !== undefined
                      ? `每人最多可创建 ${capabilities.limits.maxTeamsPerCreator} 个团队，创建后随时可在设置中改名。`
                      : "创建后随时可在团队设置中修改名称。"}
                  </small>
                </label>
              </div>
              <footer className="team-dialog-footer">
                <button type="button" className="team-btn" onClick={onClose}>
                  取消
                </button>
                <button
                  type="submit"
                  className="team-btn is-primary"
                  disabled={!displayName.trim() || submitting}
                >
                  {submitting ? "创建中…" : "创建并邀请成员"}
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
                    {teamMonogram(createdTeam.displayName)}
                  </span>
                  <div>
                    <h2>「{createdTeam.displayName}」已创建</h2>
                    <p>邀请同事加入团队，对方确认后即可直接开始协作</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => onFinish(createdTeam)}
                  aria-label="关闭邀请成员"
                >
                  <X size={18} />
                </button>
              </header>
              <nav className="team-stepper" aria-label="创建步骤">
                <span className="team-step is-done">
                  <span className="team-step-num">
                    <Check size={12} aria-hidden="true" />
                  </span>{" "}
                  命名团队
                </span>
                <span className="team-step-line" aria-hidden="true" />
                <span className="team-step is-active">
                  <span className="team-step-num">2</span> 邀请成员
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
                  稍后再邀，直接进入团队
                </button>
                <button
                  type="button"
                  className="team-btn is-primary"
                  onClick={() => onFinish(createdTeam)}
                >
                  完成，进入「{createdTeam.displayName}」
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
  const isFull = maxMembersPerTeam !== null && memberCount >= maxMembersPerTeam;
  return (
    <div className="skill-center-backdrop">
      <section className="team-dialog" role="dialog" aria-modal="true" aria-label="邀请成员">
        <header className="team-dialog-header">
          <div className="team-dialog-header-main">
            <span className="team-monogram is-lg" aria-hidden="true">
              {teamMonogram(team.displayName)}
            </span>
            <div>
              <h2>邀请成员加入「{team.displayName}」</h2>
              <p>
                {maxMembersPerTeam !== null
                  ? isFull
                    ? `当前成员 ${memberCount} / ${maxMembersPerTeam}（已满）`
                    : `当前成员 ${memberCount} / ${maxMembersPerTeam} · 受邀人确认后直接加入，无需二次审批`
                  : `当前共 ${memberCount} 位成员 · 受邀人确认后直接加入，无需二次审批`}
              </p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="返回成员列表">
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
            返回成员列表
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
  const { ask, dialog } = useActionDialog();
  const [activeTab, setActiveTab] = useState<TeamSettingsTab>("members");
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [members, setMembers] = useState<readonly TeamMember[]>([]);
  const [invitations, setInvitations] = useState<readonly TeamInvitationDto[]>([]);
  const [knownLinkUrls, setKnownLinkUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [copiedId, setCopiedId] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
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
        if (!stopped) setError(teamErrorMessage(reason, "加载团队信息失败，请稍后重试。"));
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
      ? `共 ${members.length} 位成员`
      : isFull
        ? `成员 ${members.length} / ${maxMembersPerTeam}（已满）`
        : `成员 ${members.length} / ${maxMembersPerTeam}`;

  const activeLinks = useMemo(
    () =>
      invitations.filter(
        (item): item is Extract<TeamInvitationDto, { kind: "link" }> =>
          item.kind === "link" && item.status === "active",
      ),
    [invitations],
  );
  const activeEmails = useMemo(
    () =>
      invitations.filter(
        (item): item is TeamEmailInvitationDto => item.kind === "email" && item.status === "active",
      ),
    [invitations],
  );

  const personalizationLimit = personalizationSize(personalizationContent);
  const personalizationTooLarge =
    personalizationLimit.characters > 2_000 || personalizationLimit.bytes > 8 * 1_024;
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
      setNotice("团队偏好已保存。");
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.status === 409
          ? "团队偏好已被其他管理员更新，请关闭后重新打开。"
          : teamErrorMessage(reason, "保存团队偏好失败，请重试。"),
      );
    } finally {
      setSavingPersonalization(false);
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
      setNotice("团队名称已更新。");
    } catch (reason) {
      setError(teamErrorMessage(reason, "修改团队名称失败，请重试。"));
    } finally {
      setSavingName(false);
    }
  };

  const handleLeave = async () => {
    if (isSoleOwner || api.leaveTeam === undefined) return;
    if (
      (await ask({
        title: "退出团队",
        description: `确认退出「${team.displayName}」？退出后将无法查看该团队的对话与云盘文件。`,
        confirmLabel: "退出团队",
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
      setError(teamErrorMessage(reason, "退出团队失败，请重试。"));
    }
  };

  const handleDissolve = async () => {
    if (!isOwner) return;
    if (
      (await ask({
        title: "解散团队",
        description: `永久解散「${team.displayName}」？所有成员都将失去访问权限，团队云盘与历史对话不再可访问。`,
        confirmLabel: "解散团队",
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
      setError(teamErrorMessage(reason, "解散团队失败，请重试。"));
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
      <section className="team-dialog" role="dialog" aria-modal="true" aria-label="团队设置">
        <header className="team-dialog-header">
          <div className="team-dialog-header-main">
            <span className="team-monogram is-lg" aria-hidden="true">
              {teamMonogram(team.displayName)}
            </span>
            <div>
              <h2>{team.displayName}</h2>
              <p>
                当前身份：{teamRoleLabel(team.role)} · {memberLimitLabel}
              </p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭团队设置">
            <X size={18} />
          </button>
        </header>

        <div className="team-dialog-tabs" role="tablist" aria-label="团队设置分区">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "members"}
            className={`team-dialog-tab${activeTab === "members" ? " is-active" : ""}`}
            onClick={() => setActiveTab("members")}
          >
            成员 <span className="team-badge is-neutral">{members.length}</span>
          </button>
          {personalizationEnabled && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "preference"}
              className={`team-dialog-tab${activeTab === "preference" ? " is-active" : ""}`}
              onClick={() => setActiveTab("preference")}
            >
              团队偏好
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "general"}
            className={`team-dialog-tab${activeTab === "general" ? " is-active" : ""}`}
            onClick={() => setActiveTab("general")}
          >
            设置
          </button>
        </div>

        <div className="team-dialog-body">
          {error !== undefined && (
            <div className="team-callout is-error" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <p>{error}</p>
              </div>
            </div>
          )}
          {notice !== undefined && (
            <div className="team-callout is-success" role="status">
              <Check size={16} aria-hidden="true" />
              <div>
                <p>{notice}</p>
              </div>
            </div>
          )}

          {activeTab === "members" && (
            <div className="team-tab-stack">
              <div className="team-members-toolbar">
                <div className="team-members-count">
                  <strong>{memberLimitLabel}</strong>
                  <span className="team-muted-hint">· 成员与加入状态自动更新</span>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    className="team-btn is-primary"
                    disabled={isFull}
                    onClick={() => setInviteModalOpen(true)}
                  >
                    <UserPlus size={14} aria-hidden="true" />
                    {isFull ? "成员已满，无法邀请" : "邀请成员"}
                  </button>
                ) : (
                  <span className="team-muted-hint">仅负责人或管理员可邀请与调整成员</span>
                )}
              </div>

              {canManage && isFull && (
                <div className="team-callout is-warning" role="status">
                  <Users size={16} aria-hidden="true" />
                  <div>
                    <strong>
                      团队成员已达上限（{members.length} / {maxMembersPerTeam}）
                    </strong>
                    <p>移除成员或联系管理员调高上限后，才可继续邀请新成员加入。</p>
                  </div>
                </div>
              )}

              <section className="team-member-list" aria-label="团队成员列表">
                {loading ? (
                  <p className="team-muted-hint">正在加载成员…</p>
                ) : members.length === 0 ? (
                  <p className="team-muted-hint">当前暂无成员记录。</p>
                ) : (
                  members.map((member) => {
                    const name = memberDisplayName(member);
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
                        <MemberAvatar displayName={name} avatarRef={member.avatarRef} />
                        <div className="team-member-info">
                          <div className="team-member-name-row">
                            <strong>{name}</strong>
                            {isSelf && <span className="team-badge is-neutral">我</span>}
                          </div>
                          <span className="team-member-email">
                            {member.email?.trim() ? member.email.trim() : "未绑定邮箱"}
                          </span>
                        </div>
                        <div className="team-member-actions">
                          {canEditRole ? (
                            <select
                              className="team-select"
                              aria-label={`修改 ${name} 的角色`}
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
                                    setNotice(
                                      `已更新 ${name} 的角色为${teamRoleLabel(nextRole)}。`,
                                    );
                                  })
                                  .catch((reason: unknown) =>
                                    setError(teamErrorMessage(reason, "修改角色失败，请重试。")),
                                  );
                              }}
                            >
                              <option value="owner" disabled={!isOwner}>
                                负责人
                              </option>
                              <option value="admin">管理员</option>
                              <option value="member">成员</option>
                            </select>
                          ) : (
                            <span className={teamRoleBadgeClass(member.role)}>
                              {teamRoleLabel(member.role)}
                            </span>
                          )}
                          {canRemove && (
                            <button
                              type="button"
                              className="team-btn is-sm is-ghost"
                              onClick={async () => {
                                if (
                                  (await ask({
                                    title: "移除团队成员",
                                    description: `确认将 ${name} 移出「${team.displayName}」？`,
                                    confirmLabel: "移除",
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
                                    setNotice(`已将 ${name} 移出团队。`);
                                  })
                                  .catch((reason: unknown) =>
                                    setError(teamErrorMessage(reason, "移除成员失败，请重试。")),
                                  );
                              }}
                            >
                              移除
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
                      进行中的邀请（{activeLinks.length} 条链接 · {activeEmails.length} 条邮箱邀请）
                    </span>
                    <button
                      type="button"
                      className="team-btn is-sm is-ghost"
                      onClick={() => setInviteModalOpen(true)}
                    >
                      管理全部邀请 <ArrowRight size={13} aria-hidden="true" />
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
                              <strong>邀请链接 · 加入角色：{teamRoleLabel(lnk.role)}</strong>
                            </div>
                            <small className="team-muted-hint">
                              有效期至 {formatTeamDate(lnk.expiresAt)}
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
                                {copiedId === lnk.id ? "已复制" : "复制"}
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
                                      setNotice("邀请链接已作废。");
                                    })
                                    .catch((reason: unknown) =>
                                      setError(teamErrorMessage(reason, "作废链接失败。")),
                                    );
                                }}
                              >
                                作废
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
                              {em.maskedEmail} · {teamRoleLabel(em.role)}
                            </strong>
                          </div>
                          <small className="team-muted-hint">
                            {EMAIL_DELIVERY_LABELS[em.deliveryStatus]} · 有效期至{" "}
                            {formatTeamDate(em.expiresAt)}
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
                                  setNotice("邮箱邀请已撤销。");
                                })
                                .catch((reason: unknown) =>
                                  setError(teamErrorMessage(reason, "撤销邮箱邀请失败。")),
                                );
                            }}
                          >
                            撤销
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
                  <h3 id="team-preference-heading">团队偏好</h3>
                  <p className="team-muted-hint">
                    用于该团队之后发起的所有对话；单次对话中的具体要求可以覆盖这里的偏好。
                  </p>
                </div>
                <textarea
                  rows={7}
                  value={personalizationContent}
                  readOnly={personalization !== undefined && !personalization.canEdit}
                  placeholder="例如：团队常用的分析口径、文档格式与对外沟通风格…"
                  onChange={(event) => setPersonalizationContent(event.target.value)}
                />
                <div className="team-preference-actions">
                  <small className={personalizationTooLarge ? "invalid" : undefined}>
                    {personalizationLimit.characters} / 2000 字符
                  </small>
                  {personalization?.canEdit ? (
                    <button
                      type="button"
                      className="team-btn is-primary"
                      disabled={
                        savingPersonalization || personalizationTooLarge || personalizationUnchanged
                      }
                      onClick={() => void savePersonalization()}
                    >
                      {savingPersonalization ? "保存中…" : "保存团队偏好"}
                    </button>
                  ) : (
                    <small className="team-muted-hint">
                      普通成员可查看，负责人或管理员可以修改
                    </small>
                  )}
                </div>
              </section>
            </div>
          )}

          {activeTab === "general" && (
            <div className="team-tab-stack">
              <form className="team-invite-box" onSubmit={(event) => void handleRename(event)}>
                <label className="team-field">
                  <span>团队名称</span>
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
                        {savingName ? "保存中…" : "保存名称"}
                      </button>
                    )}
                  </div>
                  <small className="team-muted-hint">
                    {canManage
                      ? "修改后会同步更新到所有成员的侧栏与团队空间。"
                      : "仅负责人或管理员可修改团队名称。"}
                  </small>
                </label>
              </form>

              <section className="team-danger-zone" aria-label="危险操作">
                <span className="team-danger-title">危险操作</span>

                {api.leaveTeam !== undefined && (
                  <div className="team-danger-row">
                    <div>
                      <strong>退出团队</strong>
                      <p>
                        {isSoleOwner
                          ? "你是当前唯一的负责人，请先在「成员」中指定其他负责人，或直接解散团队。"
                          : "退出后你将无法查看该团队的对话与云盘文件，重新加入需要再次受邀。"}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="team-btn is-danger"
                      disabled={isSoleOwner}
                      onClick={() => void handleLeave()}
                    >
                      退出团队
                    </button>
                  </div>
                )}

                {isOwner && (
                  <div className="team-danger-row">
                    <div>
                      <strong>解散团队</strong>
                      <p>
                        永久解散「{team.displayName}
                        」，所有成员都将失去访问权限，团队云盘与历史对话不再可访问。
                      </p>
                    </div>
                    <button
                      type="button"
                      className="team-btn is-danger"
                      onClick={() => void handleDissolve()}
                    >
                      解散团队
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
