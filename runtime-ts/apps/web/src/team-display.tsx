import { useState } from "react";
import { ApiError, type TeamMember, type TeamSummary } from "./api.js";

/**
 * 团队页面与账号菜单、邀请确认页共享的纯展示规则：角色文案、头像、日期与错误文案。
 * 不含团队工作台状态，避免其他页面为了几个映射函数依赖整个工作台组件。
 */
const TEAM_ROLE_LABELS: Readonly<Record<TeamSummary["role"], string>> = Object.freeze({
  owner: "负责人",
  admin: "管理员",
  member: "成员",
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
