import { message, useWorkspaceCopy, type Message } from "./i18n/copy.js";
import { BrandingFooter, BrandLogo, useBranding } from "@hoox/ui-theme/branding";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  Clock,
  LoaderCircle,
  Lock,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  AccountAccess,
  type AccountAccessApi,
  type AccountProfile,
  type AccountSession,
} from "./account-access.js";
import {
  type AcceptTeamInvitationResult,
  ApiError,
  type PublicUserAppFeaturesResult,
  type TeamInvitationPreviewDto,
  type TeamInvitationProof,
} from "./api.js";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import {
  clearPendingInviteToken,
  persistPendingInviteToken,
  TEAM_JOIN_PATH,
} from "./site-route.js";
import {
  formatTeamDate,
  MemberAvatar,
  teamErrorMessage,
  teamMonogram,
  teamRoleBadgeClass,
  teamRoleLabel,
} from "./team-display.js";

export type TeamInvitePageApi = AccountAccessApi & {
  readonly getPublicUserAppFeatures?: () => Promise<PublicUserAppFeaturesResult>;
  readonly previewTeamInvitation?: (
    proof: TeamInvitationProof,
  ) => Promise<TeamInvitationPreviewDto>;
  readonly acceptTeamInvitation?: (
    proof: TeamInvitationProof,
  ) => Promise<AcceptTeamInvitationResult>;
};

type InviteViewState =
  | { readonly kind: "loading" }
  | { readonly kind: "disabled" }
  | { readonly kind: "invalid"; readonly message?: Message }
  | { readonly kind: "expired" }
  | { readonly kind: "revoked" }
  | { readonly kind: "full"; readonly teamDisplayName?: string }
  | { readonly kind: "already_member"; readonly preview: TeamInvitationPreviewDto }
  | { readonly kind: "ready"; readonly preview: TeamInvitationPreviewDto }
  | { readonly kind: "joined"; readonly result: AcceptTeamInvitationResult }
  | { readonly kind: "error"; readonly message: Message };

/**
 * 邀请失败码到确认页状态的唯一映射。返回 undefined 表示交由调用方决定通用文案；
 * 调用方需先调用本函数并清理待处理令牌，不得在映射之外遗漏清理。
 */
function inviteFailureView(
  reason: ApiError,
  teamDisplayName?: string,
): InviteViewState | undefined {
  if (reason.code === "FEATURE_DISABLED") return { kind: "disabled" };
  if (reason.code === "TEAM_INVITATION_EXPIRED") return { kind: "expired" };
  if (reason.code === "TEAM_INVITATION_REVOKED") return { kind: "revoked" };
  if (reason.code === "TEAM_MEMBER_LIMIT_REACHED") {
    return teamDisplayName === undefined ? { kind: "full" } : { kind: "full", teamDisplayName };
  }
  if (reason.status === 404 || reason.code === "NOT_FOUND") return { kind: "invalid" };
  return undefined;
}

export function TeamInvitePage({
  api,
  token,
  accountProfile,
  onAuthenticated,
  onSwitchAccount,
  onNavigateWorkspace,
}: {
  readonly api: TeamInvitePageApi;
  readonly token: string | undefined;
  readonly accountProfile: AccountProfile | undefined;
  readonly onAuthenticated: (session: AccountSession) => void;
  readonly onSwitchAccount: () => void;
  readonly onNavigateWorkspace: (selectedTeamId?: string) => void;
}) {
  const { t, text, locale } = useWorkspaceCopy();
  const { configuration: branding } = useBranding();
  const [view, setView] = useState<InviteViewState>(() =>
    token ? { kind: "loading" } : { kind: "invalid" },
  );
  const [submitting, setSubmitting] = useState(false);
  const [acceptError, setAcceptError] = useState<Message>();

  const loadPreview = useCallback(async () => {
    if (accountProfile === undefined) return;
    if (!token) {
      clearPendingInviteToken();
      setView({ kind: "invalid" });
      return;
    }
    setView({ kind: "loading" });
    setAcceptError(undefined);
    try {
      if (api.getPublicUserAppFeatures !== undefined) {
        const featureResult = await api.getPublicUserAppFeatures();
        if (featureResult.status === "unavailable") {
          setView({ kind: "error", message: message("teamFeaturesUnavailable") });
          return;
        }
        if (!featureResult.features.teams) {
          clearPendingInviteToken();
          setView({ kind: "disabled" });
          return;
        }
      }
      if (api.previewTeamInvitation === undefined) {
        clearPendingInviteToken();
        setView({ kind: "disabled" });
        return;
      }
      const preview = await api.previewTeamInvitation({ token });
      clearPendingInviteToken();
      if (preview.status === "team_full") {
        setView({ kind: "full", teamDisplayName: preview.teamDisplayName });
      } else if (preview.status === "already_member") {
        setView({ kind: "already_member", preview });
      } else {
        setView({ kind: "ready", preview });
      }
    } catch (reason) {
      if (reason instanceof ApiError) {
        // 预览阶段的 400 与 404 同样表示链接无效；接受阶段保持原有的 400 通用文案。
        const failureView =
          inviteFailureView(reason) ??
          (reason.status === 400 ? { kind: "invalid" as const } : undefined);
        if (failureView !== undefined) {
          clearPendingInviteToken();
          setView(failureView);
          return;
        }
      }
      setView({
        kind: "error",
        message: teamErrorMessage(reason, message("loadInvitationError")),
      });
    }
  }, [accountProfile, api, token]);

  useEffect(() => {
    if (accountProfile === undefined) {
      // 仅在需要登录/社交回调恢复时暂存邀请令牌；已登录态不再滞留 sessionStorage。
      if (token) persistPendingInviteToken(token);
      return;
    }
    void loadPreview();
  }, [accountProfile, loadPreview, token]);

  const leaveToWorkspace = (selectedTeamId?: string) => {
    clearPendingInviteToken();
    onNavigateWorkspace(selectedTeamId);
  };

  if (accountProfile === undefined) {
    return (
      <AccountAccess
        api={api}
        socialCallbackPath={TEAM_JOIN_PATH}
        headingOverride={{
          badge: t("teamInvitation"),
          title: t("signInToJoinTeam"),
          subtitle: token ? t("signInToReviewInvitation") : t("signInToContinue"),
        }}
        onAuthenticated={onAuthenticated}
      />
    );
  }

  const handleAccept = async () => {
    if (!token || submitting || api.acceptTeamInvitation === undefined) return;
    setSubmitting(true);
    setAcceptError(undefined);
    try {
      const result = await api.acceptTeamInvitation({ token });
      clearPendingInviteToken();
      setView({ kind: "joined", result });
    } catch (reason) {
      if (reason instanceof ApiError) {
        const failureView = inviteFailureView(
          reason,
          view.kind === "ready" ? view.preview.teamDisplayName : undefined,
        );
        if (failureView !== undefined) {
          clearPendingInviteToken();
          setView(failureView);
          return;
        }
      }
      setAcceptError(teamErrorMessage(reason, message("joinTeamError")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="invite-landing-shell">
      <section className="invite-landing-card" aria-label={t("reviewTeamInvitation")}>
        <header className="invite-landing-brand-row">
          <div className="invite-landing-brand">
            <BrandLogo
              showName={false}
              className="invite-landing-logo"
              src={HOOX_APP_ICON_PATH}
              alt=""
              aria-hidden="true"
            />
            <strong>{branding.productName}</strong>
          </div>
          <span className="team-muted-hint">{t("teamInvitation")}</span>
        </header>

        {view.kind === "loading" && (
          <div className="invite-landing-state" role="status">
            <div className="invite-status-icon is-muted">
              <LoaderCircle size={22} className="spin" aria-hidden="true" />
            </div>
            <h2>{t("checkingInvitationLink")}</h2>
            <p className="team-muted-hint">{t("checkingInvitationStatus")}</p>
          </div>
        )}

        {view.kind === "ready" && (
          <div className="invite-landing-body">
            <div className="invite-inviter-row">
              <MemberAvatar displayName={view.preview.inviterDisplayName ?? t("teamOwner")} />
              <div>
                <strong>{view.preview.inviterDisplayName ?? t("teamOwner")}</strong>
                <div className="team-muted-hint">{t("invitedToJoinTeam")}</div>
              </div>
            </div>

            <div className="invite-team-preview">
              <span className="team-monogram is-lg" aria-hidden="true">
                {teamMonogram(view.preview.teamDisplayName, t)}
              </span>
              <div className="invite-team-preview-copy">
                <strong>{view.preview.teamDisplayName}</strong>
                <div className="invite-team-preview-meta">
                  <span>{t("invitedRoleLabel")}</span>
                  <span className={teamRoleBadgeClass(view.preview.role)}>
                    {teamRoleLabel(view.preview.role, t)}
                  </span>
                  <span>
                    {t("dottedInvitationExpiry", formatTeamDate(view.preview.expiresAt, locale))}
                  </span>
                </div>
              </div>
            </div>

            <div className="invite-account-bar">
              <span>
                {t("currentAccountLabel")}
                <strong>{accountProfile.displayName}</strong>
                {t("accountEmail", accountProfile.email)}
              </span>
              <button type="button" className="team-btn is-sm is-ghost" onClick={onSwitchAccount}>
                {t("switchAccount")}
              </button>
            </div>

            {acceptError !== undefined && (
              <div className="team-callout is-error" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <div>
                  <p>{text(acceptError)}</p>
                </div>
              </div>
            )}

            <div className="invite-landing-actions">
              <button
                type="button"
                className="team-btn is-primary is-block"
                disabled={submitting}
                onClick={() => void handleAccept()}
              >
                {submitting ? t("joiningTeam") : t("confirmJoinTeam")}
              </button>
              <button
                type="button"
                className="team-btn is-ghost is-block"
                disabled={submitting}
                onClick={() => leaveToWorkspace()}
              >
                {t("skipJoiningTeam")}
              </button>
            </div>
            <p className="invite-landing-footnote">{t("confirmJoinTeamHint")}</p>
          </div>
        )}

        {view.kind === "joined" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-brand">
              <Check size={22} aria-hidden="true" />
            </div>
            <h2>{t("joinedTeam", view.result.team.displayName)}</h2>
            <p className="team-muted-hint">
              {t("joinedTeamDescription", teamRoleLabel(view.result.team.role, t))}
            </p>
            <button
              type="button"
              className="team-btn is-primary is-block"
              onClick={() => leaveToWorkspace(view.result.team.id)}
            >
              {t("enterTeamWorkspace")}
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {view.kind === "already_member" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-brand">
              <Check size={22} aria-hidden="true" />
            </div>
            <h2>{t("alreadyTeamMember", view.preview.teamDisplayName)}</h2>
            <p className="team-muted-hint">{t("alreadyTeamMemberDescription")}</p>
            <button
              type="button"
              className="team-btn is-primary is-block"
              onClick={() => leaveToWorkspace()}
            >
              {t("enterWorkspace")}
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {view.kind === "expired" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-amber">
              <Clock size={22} aria-hidden="true" />
            </div>
            <h2>{t("invitationLinkExpired")}</h2>
            <p className="team-muted-hint">{t("invitationLinkExpiredDescription")}</p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              {t("backToWorkspace")}
            </button>
          </div>
        )}

        {view.kind === "revoked" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-red">
              <Ban size={22} aria-hidden="true" />
            </div>
            <h2>{t("invitationLinkRevoked")}</h2>
            <p className="team-muted-hint">{t("invitationLinkRevokedDescription")}</p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              {t("backToWorkspace")}
            </button>
          </div>
        )}

        {view.kind === "full" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-amber">
              <Users size={22} aria-hidden="true" />
            </div>
            <h2>{t("teamIsFull")}</h2>
            <p className="team-muted-hint">
              {view.teamDisplayName ? `「${view.teamDisplayName}」` : t("thisTeam")}
              {t("teamIsFullDescription")}
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              {t("backToWorkspace")}
            </button>
          </div>
        )}

        {view.kind === "disabled" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-muted">
              <Lock size={22} aria-hidden="true" />
            </div>
            <h2>{t("teamsDisabled")}</h2>
            <p className="team-muted-hint">{t("teamsDisabledDescription")}</p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              {t("backToPersonalWorkspace")}
            </button>
          </div>
        )}

        {view.kind === "invalid" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-amber">
              <AlertTriangle size={22} aria-hidden="true" />
            </div>
            <h2>{t("invalidInvitationLink")}</h2>
            <p className="team-muted-hint">
              {text(view.message) ?? t("invalidInvitationLinkDescription")}
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              {t("backToWorkspace")}
            </button>
          </div>
        )}

        {view.kind === "error" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-red">
              <AlertTriangle size={22} aria-hidden="true" />
            </div>
            <h2>{t("invitationUnavailable")}</h2>
            <p className="team-muted-hint">{text(view.message)}</p>
            <div className="invite-landing-actions">
              <button
                type="button"
                className="team-btn is-primary is-block"
                onClick={() => void loadPreview()}
              >
                {t("retry")}
              </button>
              <button
                type="button"
                className="team-btn is-ghost is-block"
                onClick={() => leaveToWorkspace()}
              >
                {t("backToWorkspace")}
              </button>
            </div>
          </div>
        )}

        <BrandingFooter label={t("platformLinks")} />
      </section>
    </main>
  );
}
