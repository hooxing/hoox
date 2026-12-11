import { type Translate, zh, type Message, message, useWorkspaceCopy } from "./i18n/copy.js";
import type { UiLocale } from "@hoox/ui-theme/locale";
import { useState } from "react";
import { apiErrorCopy, ApiError, type TeamMember, type TeamSummary } from "./api.js";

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
  const { t } = useWorkspaceCopy();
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
      {teamMonogram(displayName, t)}
    </span>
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
