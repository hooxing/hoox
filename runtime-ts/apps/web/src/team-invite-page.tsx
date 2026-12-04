import { BrandLogo, BrandingFooter, useBranding } from "@hoox/ui-theme/branding";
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
} from "./team-workspace.js";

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
  | { readonly kind: "invalid"; readonly message?: string }
  | { readonly kind: "expired" }
  | { readonly kind: "revoked" }
  | { readonly kind: "full"; readonly teamDisplayName?: string }
  | { readonly kind: "already_member"; readonly preview: TeamInvitationPreviewDto }
  | { readonly kind: "ready"; readonly preview: TeamInvitationPreviewDto }
  | { readonly kind: "joined"; readonly result: AcceptTeamInvitationResult }
  | { readonly kind: "error"; readonly message: string };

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
  const { configuration: branding } = useBranding();
  const [view, setView] = useState<InviteViewState>(() =>
    token ? { kind: "loading" } : { kind: "invalid" },
  );
  const [submitting, setSubmitting] = useState(false);
  const [acceptError, setAcceptError] = useState<string>();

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
          setView({ kind: "error", message: "暂时无法读取团队功能设置，请稍后重试。" });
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
        if (reason.code === "FEATURE_DISABLED") {
          clearPendingInviteToken();
          setView({ kind: "disabled" });
          return;
        }
        if (reason.code === "TEAM_INVITATION_EXPIRED") {
          clearPendingInviteToken();
          setView({ kind: "expired" });
          return;
        }
        if (reason.code === "TEAM_INVITATION_REVOKED") {
          clearPendingInviteToken();
          setView({ kind: "revoked" });
          return;
        }
        if (reason.code === "TEAM_MEMBER_LIMIT_REACHED") {
          clearPendingInviteToken();
          setView({ kind: "full" });
          return;
        }
        if (reason.status === 404 || reason.status === 400 || reason.code === "NOT_FOUND") {
          clearPendingInviteToken();
          setView({ kind: "invalid" });
          return;
        }
      }
      setView({
        kind: "error",
        message: teamErrorMessage(reason, "加载邀请信息失败，请稍后重试。"),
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
          badge: "团队邀请",
          title: "登录后确认加入团队",
          subtitle: token
            ? "请先登录或注册你的账号，完成后将自动展示团队邀请详情，确认后直接加入。"
            : "请先登录你的账号以继续访问工作台。",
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
        if (reason.code === "FEATURE_DISABLED") {
          clearPendingInviteToken();
          setView({ kind: "disabled" });
          return;
        }
        if (reason.code === "TEAM_INVITATION_EXPIRED") {
          clearPendingInviteToken();
          setView({ kind: "expired" });
          return;
        }
        if (reason.code === "TEAM_INVITATION_REVOKED") {
          clearPendingInviteToken();
          setView({ kind: "revoked" });
          return;
        }
        if (reason.code === "TEAM_MEMBER_LIMIT_REACHED") {
          clearPendingInviteToken();
          setView({
            kind: "full",
            ...(view.kind === "ready" ? { teamDisplayName: view.preview.teamDisplayName } : {}),
          });
          return;
        }
        if (reason.status === 404 || reason.code === "NOT_FOUND") {
          clearPendingInviteToken();
          setView({ kind: "invalid" });
          return;
        }
      }
      setAcceptError(teamErrorMessage(reason, "加入团队失败，请稍后重试。"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="invite-landing-shell">
      <section className="invite-landing-card" aria-label="团队邀请确认">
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
          <span className="team-muted-hint">团队邀请</span>
        </header>

        {view.kind === "loading" && (
          <div className="invite-landing-state" role="status">
            <div className="invite-status-icon is-muted">
              <LoaderCircle size={22} className="spin" aria-hidden="true" />
            </div>
            <h2>正在核验邀请链接…</h2>
            <p className="team-muted-hint">请稍候，正在确认团队邀请状态。</p>
          </div>
        )}

        {view.kind === "ready" && (
          <div className="invite-landing-body">
            <div className="invite-inviter-row">
              <MemberAvatar displayName={view.preview.inviterDisplayName ?? "团队负责人"} />
              <div>
                <strong>{view.preview.inviterDisplayName ?? "团队负责人"}</strong>
                <div className="team-muted-hint">邀请你加入团队</div>
              </div>
            </div>

            <div className="invite-team-preview">
              <span className="team-monogram is-lg" aria-hidden="true">
                {teamMonogram(view.preview.teamDisplayName)}
              </span>
              <div className="invite-team-preview-copy">
                <strong>{view.preview.teamDisplayName}</strong>
                <div className="invite-team-preview-meta">
                  <span>加入后角色：</span>
                  <span className={teamRoleBadgeClass(view.preview.role)}>
                    {teamRoleLabel(view.preview.role)}
                  </span>
                  <span>· 有效期至 {formatTeamDate(view.preview.expiresAt)}</span>
                </div>
              </div>
            </div>

            <div className="invite-account-bar">
              <span>
                当前账号：<strong>{accountProfile.displayName}</strong>（{accountProfile.email}）
              </span>
              <button type="button" className="team-btn is-sm is-ghost" onClick={onSwitchAccount}>
                切换账号
              </button>
            </div>

            {acceptError !== undefined && (
              <div className="team-callout is-error" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <div>
                  <p>{acceptError}</p>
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
                {submitting ? "正在加入团队…" : "确认加入团队"}
              </button>
              <button
                type="button"
                className="team-btn is-ghost is-block"
                disabled={submitting}
                onClick={() => leaveToWorkspace()}
              >
                暂不加入，返回个人空间
              </button>
            </div>
            <p className="invite-landing-footnote">确认后立即加入团队，无需等待负责人审批</p>
          </div>
        )}

        {view.kind === "joined" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-brand">
              <Check size={22} aria-hidden="true" />
            </div>
            <h2>已加入「{view.result.team.displayName}」</h2>
            <p className="team-muted-hint">
              你已成为该团队的{teamRoleLabel(view.result.team.role)}
              ，团队对话与云盘已自动同步到你的工作台。
            </p>
            <button
              type="button"
              className="team-btn is-primary is-block"
              onClick={() => leaveToWorkspace(view.result.team.id)}
            >
              进入团队空间 <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {view.kind === "already_member" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-brand">
              <Check size={22} aria-hidden="true" />
            </div>
            <h2>你已是「{view.preview.teamDisplayName}」成员</h2>
            <p className="team-muted-hint">
              当前账号已在该团队中，无需重复加入，可以直接进入工作台继续协作。
            </p>
            <button
              type="button"
              className="team-btn is-primary is-block"
              onClick={() => leaveToWorkspace()}
            >
              进入工作台 <ArrowRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {view.kind === "expired" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-amber">
              <Clock size={22} aria-hidden="true" />
            </div>
            <h2>邀请链接已过期</h2>
            <p className="team-muted-hint">
              团队邀请链接的有效期固定为 7
              天，该链接已失效。请联系团队负责人或管理员重新生成一条链接。
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              返回工作台
            </button>
          </div>
        )}

        {view.kind === "revoked" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-red">
              <Ban size={22} aria-hidden="true" />
            </div>
            <h2>邀请链接已作废</h2>
            <p className="team-muted-hint">
              团队负责人或管理员已撤销此链接。如需加入团队，请联系对方获取新的邀请链接或邮箱邀请。
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              返回工作台
            </button>
          </div>
        )}

        {view.kind === "full" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-amber">
              <Users size={22} aria-hidden="true" />
            </div>
            <h2>团队成员数量已达上限</h2>
            <p className="team-muted-hint">
              {view.teamDisplayName ? `「${view.teamDisplayName}」` : "该团队"}
              已达到管理员设置的单团队成员上限，暂时无法加入。请联系团队负责人处理后再试。
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              返回工作台
            </button>
          </div>
        )}

        {view.kind === "disabled" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-muted">
              <Lock size={22} aria-hidden="true" />
            </div>
            <h2>团队功能当前未开启</h2>
            <p className="team-muted-hint">
              管理员已关闭用户端的团队协作功能，暂时无法通过邀请链接加入团队。如需使用请联系平台管理员。
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              返回个人空间
            </button>
          </div>
        )}

        {view.kind === "invalid" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-amber">
              <AlertTriangle size={22} aria-hidden="true" />
            </div>
            <h2>邀请链接无效</h2>
            <p className="team-muted-hint">
              {view.message ??
                "该邀请链接不存在或已失效，请确认链接完整，或联系团队负责人重新生成。"}
            </p>
            <button type="button" className="team-btn is-block" onClick={() => leaveToWorkspace()}>
              返回工作台
            </button>
          </div>
        )}

        {view.kind === "error" && (
          <div className="invite-landing-state">
            <div className="invite-status-icon is-red">
              <AlertTriangle size={22} aria-hidden="true" />
            </div>
            <h2>暂时无法确认邀请</h2>
            <p className="team-muted-hint">{view.message}</p>
            <div className="invite-landing-actions">
              <button
                type="button"
                className="team-btn is-primary is-block"
                onClick={() => void loadPreview()}
              >
                重试
              </button>
              <button
                type="button"
                className="team-btn is-ghost is-block"
                onClick={() => leaveToWorkspace()}
              >
                返回工作台
              </button>
            </div>
          </div>
        )}

        <BrandingFooter />
      </section>
    </main>
  );
}
