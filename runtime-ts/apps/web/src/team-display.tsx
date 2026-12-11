import type { UiLocale } from "@hoox/ui-theme/locale";
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import { ApiError, apiErrorCopy, type TeamMember, type TeamSummary } from "./api.js";
import { type Message, message, type Translate, zh } from "./i18n/copy.js";

/**
 * 团队页面与账号菜单、邀请确认页共享的纯展示规则：角色文案、头像、日期与错误文案。
 * 不含团队工作台状态，避免其他页面为了几个映射函数依赖整个工作台组件。
 */
export function teamRoleLabel(role: TeamSummary["role"], t: Translate = zh): string {
  return t(role);
}

export function teamRoleBadgeClass(role: TeamSummary["role"]): string {
  if (role === "owner") return "team-badge is-owner";
  if (role === "admin") return "team-badge is-admin";
  return "team-badge is-member";
}

export function teamMonogram(name: string, t: Translate = zh): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : t("teamInitial");
}

/** 成员展示名只使用姓名或邮箱前缀，绝不向用户回显内部 userId。 */
export function memberDisplayName(
  member: Pick<TeamMember, "displayName" | "email">,
  t: Translate = zh,
): string {
  const name = member.displayName?.trim();
  if (name) return name;
  const email = member.email?.trim();
  if (email) {
    const local = email.split("@")[0]?.trim();
    if (local) return local;
    return email;
  }
  return t("unnamedMember");
}

export function MemberAvatar({
  userId,
  displayName,
  avatarRef,
  size = "md",
}: {
  readonly userId?: string | null | undefined;
  readonly displayName: string;
  readonly avatarRef?: string | null | undefined;
  readonly size?: "sm" | "md" | "lg";
}) {
  const sizeClass = size === "md" ? "" : ` is-${size}`;
  return (
    <UserAvatar
      userId={userId}
      displayName={displayName}
      avatarRef={avatarRef}
      className={`team-avatar${sizeClass}`}
    />
  );
}

export function formatTeamDate(iso: string, locale: UiLocale = "zh-CN"): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function teamErrorMessage(reason: unknown, fallback: Message): Message {
  if (!(reason instanceof ApiError)) return fallback;
  switch (reason.code) {
    case "FEATURE_DISABLED":
      return message("teamsDisabledError");
    case "TEAM_CREATION_FORBIDDEN":
      return message("teamCreationForbidden");
    case "TEAM_CREATION_LIMIT_REACHED":
      return message("teamCreationLimitError");
    case "TEAM_MEMBER_LIMIT_REACHED":
      return message("teamMemberLimitError");
    case "TEAM_LAST_OWNER":
      return message("lastTeamOwnerError");
    case "TEAM_EMAIL_INVITES_UNAVAILABLE":
      return message("emailInvitationsUnavailableError");
    case "TEAM_INVITATION_EXPIRED":
      return message("invitationExpiredError");
    case "TEAM_INVITATION_REVOKED":
      return message("invitationRevokedError");
    case "RATE_LIMITED":
      return message("rateLimited");
    default:
      return { ...apiErrorCopy(reason, fallback.key), chinese: zh(fallback.key) };
  }
}
