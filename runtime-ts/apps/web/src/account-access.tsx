import { adminEntryHref, publicSiteHref } from "./site-route.js";
import { message, useWorkspaceCopy, type Message, zh } from "./i18n/copy.js";
import { ThemeLanguageSwitch } from "@hoox/ui-theme/theme";
import { BrandingFooter, BrandLogo, useBranding } from "@hoox/ui-theme/branding";
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import {
  ArrowUpRight,
  Check,
  ChevronUp,
  LogOut,
  MailCheck,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  UserRound,
  X,
} from "lucide-react";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import {
  apiErrorCopy,
  type PendingTeamEmailInvitationDto,
  type TeamCapabilities,
  type TeamSummary,
} from "./api.js";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import { teamErrorMessage, teamMonogram, teamRoleLabel } from "./team-display.js";

// 用户端工作台独占的会话键；后台使用独立键，两端互不读写。
export const ACCOUNT_SESSION_STORAGE_KEY = "hoox.auth-session.v2";
export type AccountProfile = {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly canAccessAdmin?: boolean;
};

export type AccountSession = {
  readonly profile: AccountProfile;
  readonly accessToken: string;
  readonly expiresAt: string;
};

export type IdentityProviderKey = "google" | "github" | "wechat" | "qq";
export type SocialSignInProviderKey = IdentityProviderKey | "custom";
export type IdentityAuthConfiguration = {
  readonly emailPasswordEnabled: boolean;
  readonly emailVerificationEnabled: boolean;
  readonly registrationEnabled: boolean;
  readonly phoneEnabled: boolean;
  readonly providers: readonly { readonly key: IdentityProviderKey; readonly enabled: boolean }[];
  readonly customOidc?: {
    readonly providerId: string;
    readonly displayName: string;
  };
};

export type AccountAccessApi = {
  registerAccount(input: {
    readonly displayName: string;
    readonly email: string;
    readonly password: string;
  }): Promise<AccountSession>;
  loginAccount(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<AccountSession>;
  getIdentityConfiguration?(): Promise<IdentityAuthConfiguration>;
  signUpWithEmail?(input: {
    readonly displayName: string;
    readonly email: string;
    readonly password: string;
  }): Promise<
    | AccountSession
    | {
        readonly emailVerificationRequired: true;
        readonly emailVerificationCodeSent: boolean;
      }
  >;
  resendEmailVerificationOtp?(email: string): Promise<void>;
  verifyEmailOtp?(email: string, otp: string): Promise<AccountSession>;
  signInWithEmail?(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<AccountSession>;
  beginSocialSignIn?(provider: SocialSignInProviderKey, callbackURL: string): Promise<string>;
  sendPhoneOtp?(phoneNumber: string): Promise<void>;
  verifyPhoneOtp?(phoneNumber: string, code: string): Promise<AccountSession>;
};

export const developmentAccount: AccountProfile = Object.freeze({
  id: "dev-user-a",
  displayName: "Hoox",
  email: "dev-user-a@local.hoox",
});

export const developmentSession: AccountSession = Object.freeze({
  profile: developmentAccount,
  accessToken: "dev-user-a",
  expiresAt: "2099-12-31T23:59:59.000Z",
});

function normalizeEmail(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

function parseSession(value: string | null): AccountSession | undefined {
  if (value === null) return undefined;
  try {
    const candidate = JSON.parse(value) as {
      readonly profile?: Partial<AccountProfile>;
      readonly accessToken?: unknown;
      readonly expiresAt?: unknown;
    };
    const profile = candidate.profile;
    if (
      profile === undefined ||
      typeof profile.id !== "string" ||
      typeof profile.displayName !== "string" ||
      typeof profile.email !== "string" ||
      profile.id.trim().length === 0 ||
      profile.displayName.trim().length === 0 ||
      normalizeEmail(profile.email).length === 0 ||
      typeof candidate.accessToken !== "string" ||
      candidate.accessToken.length === 0 ||
      typeof candidate.expiresAt !== "string" ||
      !Number.isFinite(Date.parse(candidate.expiresAt)) ||
      Date.parse(candidate.expiresAt) <= Date.now()
    ) {
      return undefined;
    }
    return {
      profile: {
        id: profile.id,
        displayName: profile.displayName.trim(),
        email: normalizeEmail(profile.email),
      },
      accessToken: candidate.accessToken,
      expiresAt: candidate.expiresAt,
    };
  } catch {
    return undefined;
  }
}

export function readAccountSession(storage: Storage): AccountSession | undefined {
  try {
    return parseSession(storage.getItem(ACCOUNT_SESSION_STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export function persistAccountSession(storage: Storage, session: AccountSession): void {
  try {
    storage.setItem(ACCOUNT_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // 浏览器禁用持久化时仍允许当前页面保持登录状态。
  }
}

export function clearAccountSession(storage: Storage): void {
  try {
    storage.removeItem(ACCOUNT_SESSION_STORAGE_KEY);
  } catch {
    // 浏览器禁用持久化时由 React 当前页面状态完成退出。
  }
}

function accountErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function accountErrorMessage(error: unknown, mode: "login" | "register"): Message {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? Number((error as { readonly status?: unknown }).status)
      : 0;
  const fallback = mode === "login" ? "signInError" : "registrationError";
  const legacyCopy =
    status === 401
      ? "invalidCredentials"
      : status === 409
        ? "emailAlreadyRegistered"
        : status === 400
          ? "invalidAccountDetails"
          : fallback;
  const englishCopy = apiErrorCopy(error, fallback);
  return { ...englishCopy, chinese: zh(legacyCopy) };
}

export function AccountAccess({
  api,
  storage = window.localStorage,
  headingOverride,
  socialCallbackPath,
  onAuthenticated,
}: {
  readonly api: AccountAccessApi;
  readonly storage?: Storage;
  readonly headingOverride?: {
    readonly badge?: string;
    readonly title: string;
    readonly subtitle: string;
  };
  readonly socialCallbackPath?: string;
  readonly onAuthenticated: (session: AccountSession) => void;
}) {
  const { t, text } = useWorkspaceCopy();
  const [mode, setMode] = useState<"login" | "register">("login");
  const { configuration: branding } = useBranding();
  const [method, setMethod] = useState<"email" | "phone">("email");
  const [configuration, setConfiguration] = useState<IdentityAuthConfiguration>({
    emailPasswordEnabled: true,
    emailVerificationEnabled: false,
    registrationEnabled: true,
    phoneEnabled: false,
    providers: [],
  });
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [emailVerificationPending, setEmailVerificationPending] = useState(false);
  const [emailVerificationCodeSent, setEmailVerificationCodeSent] = useState(false);
  const [emailVerificationCode, setEmailVerificationCode] = useState("");
  const [emailVerificationResendCooldown, setEmailVerificationResendCooldown] = useState(0);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [phoneCode, setPhoneCode] = useState("");
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [error, setError] = useState<Message>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (emailVerificationResendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setEmailVerificationResendCooldown((seconds) => Math.max(0, seconds - 1));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [emailVerificationResendCooldown]);

  useEffect(() => {
    let active = true;
    void api
      .getIdentityConfiguration?.()
      .then((value) => {
        if (active) setConfiguration(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  const authenticate = (session: AccountSession) => {
    persistAccountSession(storage, session);
    onAuthenticated(session);
  };

  const switchMode = (nextMode: "login" | "register") => {
    setMode(nextMode);
    setMethod("email");
    setError(undefined);
    setPassword("");
    setConfirmation("");
    setEmailVerificationPending(false);
    setEmailVerificationCodeSent(false);
    setEmailVerificationCode("");
    setEmailVerificationResendCooldown(0);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(undefined);
    if (emailVerificationPending) {
      if (emailVerificationCode.trim().length === 0) {
        setError(message("enterEmailCode"));
        return;
      }
      if (api.verifyEmailOtp === undefined) {
        setError(message("emailVerificationUnavailable"));
        return;
      }
      setSubmitting(true);
      try {
        authenticate(await api.verifyEmailOtp(normalizeEmail(email), emailVerificationCode.trim()));
      } catch (reason) {
        const status =
          typeof reason === "object" && reason !== null && "status" in reason
            ? Number((reason as { readonly status?: unknown }).status)
            : 0;
        setError(
          status === 400
            ? message("invalidVerificationCode")
            : accountErrorMessage(reason, "register"),
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }
    if (method === "phone") {
      const normalizedPhone = phoneNumber.trim();
      if (!/^\+[1-9][0-9]{7,14}$/u.test(normalizedPhone)) {
        setError(message("enterInternationalPhone"));
        return;
      }
      setSubmitting(true);
      try {
        if (!phoneCodeSent) {
          if (api.sendPhoneOtp === undefined) throw new Error("PHONE_AUTH_UNAVAILABLE");
          await api.sendPhoneOtp(normalizedPhone);
          setPhoneCodeSent(true);
        } else {
          if (api.verifyPhoneOtp === undefined || phoneCode.trim().length === 0) {
            setError(message("enterSmsCode"));
            return;
          }
          authenticate(await api.verifyPhoneOtp(normalizedPhone, phoneCode.trim()));
        }
      } catch (reason) {
        setError(accountErrorMessage(reason, "login"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const normalizedEmail = normalizeEmail(email);
    if (normalizedEmail.length < 3 || !normalizedEmail.includes("@")) {
      setError(message("enterValidEmail"));
      return;
    }
    if (password.length < 8) {
      setError(message("passwordMinimum"));
      return;
    }
    if (mode === "register" && displayName.trim().length < 2) {
      setError(message("nameMinimum"));
      return;
    }
    if (mode === "register" && password !== confirmation) {
      setError(message("passwordMismatch"));
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "register") {
        const result = await (api.signUpWithEmail ?? api.registerAccount)({
          displayName: displayName.trim(),
          email: normalizedEmail,
          password,
        });
        if ("emailVerificationRequired" in result) {
          setEmailVerificationPending(true);
          setEmailVerificationCodeSent(result.emailVerificationCodeSent);
          setEmailVerificationResendCooldown(60);
          if (!result.emailVerificationCodeSent) {
            setError(message("initialEmailCodeUnconfirmed"));
          }
          return;
        }
        authenticate(result);
      } else {
        authenticate(
          await (api.signInWithEmail ?? api.loginAccount)({
            email: normalizedEmail,
            password,
          }),
        );
      }
    } catch (reason) {
      const status =
        typeof reason === "object" && reason !== null && "status" in reason
          ? Number((reason as { readonly status?: unknown }).status)
          : 0;
      if (
        mode === "login" &&
        configuration.emailVerificationEnabled &&
        status === 403 &&
        accountErrorCode(reason) === "EMAIL_NOT_VERIFIED"
      ) {
        setEmailVerificationPending(true);
        setEmailVerificationCodeSent(false);
        setError(message("verifyEmailFirst"));
      } else {
        setError(accountErrorMessage(reason, mode));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const resendEmailVerificationCode = async () => {
    if (api.resendEmailVerificationOtp === undefined) {
      setError(message("emailVerificationUnavailable"));
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await api.resendEmailVerificationOtp(normalizeEmail(email));
      setEmailVerificationCodeSent(true);
      setEmailVerificationResendCooldown(60);
    } catch (reason) {
      const status =
        typeof reason === "object" && reason !== null && "status" in reason
          ? Number((reason as { readonly status?: unknown }).status)
          : 0;
      if (status === 429) {
        setEmailVerificationResendCooldown(60);
        setError(message("emailResendRateLimit"));
      } else {
        setError(accountErrorMessage(reason, "register"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const socialSignIn = async (provider: SocialSignInProviderKey) => {
    if (api.beginSocialSignIn === undefined) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const callbackURL =
        socialCallbackPath !== undefined
          ? new URL(socialCallbackPath, window.location.origin)
          : new URL(window.location.href);
      callbackURL.searchParams.delete("error");
      callbackURL.hash = "";
      window.location.assign(await api.beginSocialSignIn(provider, callbackURL.href));
    } catch (reason) {
      setError(accountErrorMessage(reason, "login"));
      setSubmitting(false);
    }
  };

  const enabledProviders = configuration.providers.filter((provider) => provider.enabled);
  const customOidc =
    configuration.customOidc !== undefined &&
    configuration.customOidc.providerId.trim().length > 0 &&
    configuration.customOidc.displayName.trim().length > 0
      ? {
          providerId: configuration.customOidc.providerId.trim(),
          displayName: configuration.customOidc.displayName.trim(),
        }
      : undefined;
  const hasSocialProviders = enabledProviders.length > 0 || customOidc !== undefined;
  return (
    <main className="account-access-shell">
      <section className="account-access-card" aria-labelledby="account-access-title">
        <div className="account-access-topbar">
          <a href={publicSiteHref()} aria-label={t("publicSite")} title={t("publicSite")}>
            <BrandLogo
              showName={false}
              className="account-access-brand"
              src={HOOX_APP_ICON_PATH}
              alt=""
            />
          </a>
          <ThemeLanguageSwitch />
        </div>
        <div className="account-access-heading">
          <span>
            {headingOverride?.badge ??
              (branding.productName === "Hoox"
                ? "HOOX WORKSPACE"
                : `${branding.productName} WORKSPACE`)}
          </span>
          <h1 id="account-access-title">
            {headingOverride?.title ??
              (mode === "login" ? t("welcomeBack") : t("createYourAccount"))}
          </h1>
          <p>
            {headingOverride?.subtitle ??
              (mode === "login" ? t("signInSubtitle") : t("registrationSubtitle"))}
          </p>
        </div>
        <div className="account-access-tabs" role="tablist" aria-label={t("accountActions")}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            onClick={() => switchMode("login")}
          >
            {t("signIn")}
          </button>
          {configuration.registrationEnabled && configuration.emailPasswordEnabled && (
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              onClick={() => switchMode("register")}
            >
              {t("signUp")}
            </button>
          )}
        </div>
        {mode === "login" && configuration.phoneEnabled && (
          <div className="account-access-methods">
            <button
              type="button"
              className={method === "email" ? "active" : ""}
              onClick={() => setMethod("email")}
            >
              {t("email")}
            </button>
            <button
              type="button"
              className={method === "phone" ? "active" : ""}
              onClick={() => setMethod("phone")}
            >
              {t("phoneNumber")}
            </button>
          </div>
        )}
        {method === "email" && configuration.emailPasswordEnabled ? (
          <form className="account-access-form" onSubmit={(event) => void submit(event)}>
            {emailVerificationPending ? (
              <>
                <div className="account-email-verification-status" aria-live="polite">
                  <span aria-hidden="true">
                    <MailCheck size={20} />
                  </span>
                  <div>
                    <strong>{t("checkEmailCode")}</strong>
                    <p>
                      {emailVerificationCodeSent
                        ? t("emailCodeSentTo")
                        : t("emailAwaitingVerification")}
                      <b>{normalizeEmail(email)}</b>
                    </p>
                  </div>
                </div>
                <label className="account-email-otp-field">
                  {t("emailVerificationCode")}
                  <input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    pattern="[0-9]{6}"
                    value={emailVerificationCode}
                    onChange={(event) =>
                      setEmailVerificationCode(
                        event.target.value.replace(/[^0-9]/gu, "").slice(0, 6),
                      )
                    }
                    placeholder={t("enterSixDigitCode")}
                  />
                </label>
              </>
            ) : (
              <>
                {mode === "register" && (
                  <label>
                    {t("displayName")}
                    <input
                      autoComplete="name"
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                      placeholder={t("yourName")}
                    />
                  </label>
                )}
                <label>
                  {t("email")}
                  <input
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="name@example.com"
                  />
                </label>
                <label>
                  {t("password")}
                  <input
                    type="password"
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={t("eightCharactersMinimum")}
                  />
                </label>
                {mode === "register" && (
                  <label>
                    {t("confirmPassword")}
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                      placeholder={t("reenterPassword")}
                    />
                  </label>
                )}
              </>
            )}
            {error !== undefined && (
              <div className="account-access-error" role="alert">
                {text(error)}
              </div>
            )}
            <button className="account-access-submit" type="submit" disabled={submitting}>
              {submitting
                ? t("pleaseWait")
                : emailVerificationPending
                  ? t("verifyAndSignIn")
                  : mode === "login"
                    ? t("signIn")
                    : t("createAccount")}
            </button>
            {emailVerificationPending && (
              <div className="account-email-verification-actions">
                <button
                  type="button"
                  className="account-access-secondary"
                  disabled={submitting || emailVerificationResendCooldown > 0}
                  onClick={() => void resendEmailVerificationCode()}
                >
                  <RefreshCw size={15} />
                  {emailVerificationResendCooldown > 0
                    ? t("resendCountdown", emailVerificationResendCooldown)
                    : emailVerificationCodeSent
                      ? t("resendCode")
                      : t("sendCode")}
                </button>
                <small>{t("verificationCodeValidity")}</small>
              </div>
            )}
          </form>
        ) : method === "phone" && configuration.phoneEnabled ? (
          <form className="account-access-form" onSubmit={(event) => void submit(event)}>
            <label>
              {t("phoneNumber")}
              <input
                type="tel"
                autoComplete="tel"
                value={phoneNumber}
                onChange={(event) => setPhoneNumber(event.target.value)}
                placeholder="+8613800138000"
              />
            </label>
            {phoneCodeSent && (
              <label>
                {t("smsVerificationCode")}
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={phoneCode}
                  onChange={(event) => setPhoneCode(event.target.value)}
                />
              </label>
            )}
            {error !== undefined && (
              <div className="account-access-error" role="alert">
                {text(error)}
              </div>
            )}
            <button className="account-access-submit" type="submit" disabled={submitting}>
              {submitting ? t("pleaseWait") : phoneCodeSent ? t("verifyAndSignIn") : t("sendCode")}
            </button>
          </form>
        ) : customOidc !== undefined ? (
          error !== undefined ? (
            <div className="account-access-error" role="alert">
              {text(error)}
            </div>
          ) : null
        ) : (
          <p className="empty-state">{t("signInMethodDisabled")}</p>
        )}
        {mode === "login" && hasSocialProviders && (
          <div className="account-social-providers">
            <span>{t("otherSignInOptions")}</span>
            {enabledProviders.map((provider) => (
              <button
                key={provider.key}
                type="button"
                disabled={submitting}
                onClick={() => void socialSignIn(provider.key)}
              >
                {provider.key === "google"
                  ? "Google"
                  : provider.key === "github"
                    ? "GitHub"
                    : provider.key === "wechat"
                      ? t("wechat")
                      : "QQ"}
              </button>
            ))}
            {customOidc !== undefined && (
              <button
                key={`custom:${customOidc.providerId}`}
                type="button"
                disabled={submitting}
                onClick={() => void socialSignIn("custom")}
              >
                {customOidc.displayName}
              </button>
            )}
          </div>
        )}
        {mode === "login" && api.getIdentityConfiguration === undefined && (
          <button
            className="development-account-button"
            type="button"
            onClick={() => authenticate(developmentSession)}
          >
            <ShieldCheck size={16} />
            {t("useDevelopmentAccount")}
          </button>
        )}
        <BrandingFooter label={t("platformLinks")} />
      </section>
    </main>
  );
}

export function AccountMenu({
  profile,
  canAccessAdmin = false,
  teamsEnabled = false,
  teams = [],
  selectedTeamId,
  teamCapabilities,
  pendingInvitations = [],
  onMenuOpen,
  onSelectTeam,
  onOpenTeamSettings,
  onOpenCreateTeam,
  onAcceptPendingInvitation,
  onIgnorePendingInvitation,
  onSignOut,
  navigationReturnFocusRef,
}: {
  readonly profile: AccountProfile;
  readonly canAccessAdmin?: boolean;
  readonly teamsEnabled?: boolean;
  readonly teams?: readonly TeamSummary[];
  readonly selectedTeamId?: string;
  readonly teamCapabilities?: TeamCapabilities;
  readonly pendingInvitations?: readonly PendingTeamEmailInvitationDto[];
  readonly onMenuOpen?: () => void;
  readonly onSelectTeam?: (teamId: string) => void;
  readonly onOpenTeamSettings?: (teamId: string) => void;
  readonly onOpenCreateTeam?: () => void;
  readonly onAcceptPendingInvitation?: (inviteId: string) => Promise<void>;
  readonly onIgnorePendingInvitation?: (inviteId: string) => Promise<void>;
  readonly onSignOut: () => void;
  readonly navigationReturnFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { t, text } = useWorkspaceCopy();
  const [open, setOpen] = useState(false);
  const [inviteBusyId, setInviteBusyId] = useState<string>();
  const [inviteError, setInviteError] = useState<Message>();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeFromOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeFromEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        rootRef.current?.querySelector<HTMLButtonElement>(".account-menu-trigger")?.focus();
      }
    };
    document.addEventListener("pointerdown", closeFromOutside);
    document.addEventListener("keydown", closeFromEscape);
    return () => {
      document.removeEventListener("pointerdown", closeFromOutside);
      document.removeEventListener("keydown", closeFromEscape);
    };
  }, [open]);

  const runAction = (action: (() => void) | undefined) => {
    setOpen(false);
    action?.();
  };

  const toggleOpen = () => {
    setInviteError(undefined);
    setOpen((value) => {
      const next = !value;
      if (next) onMenuOpen?.();
      return next;
    });
  };

  const handleAcceptInvite = async (inviteId: string) => {
    if (onAcceptPendingInvitation === undefined || inviteBusyId !== undefined) return;
    setInviteBusyId(inviteId);
    setInviteError(undefined);
    try {
      await onAcceptPendingInvitation(inviteId);
      setOpen(false);
    } catch (reason) {
      setInviteError(teamErrorMessage(reason, message("acceptInvitationError")));
    } finally {
      setInviteBusyId(undefined);
    }
  };

  const handleIgnoreInvite = async (inviteId: string) => {
    if (onIgnorePendingInvitation === undefined || inviteBusyId !== undefined) return;
    setInviteBusyId(inviteId);
    setInviteError(undefined);
    try {
      await onIgnorePendingInvitation(inviteId);
    } catch (reason) {
      setInviteError(teamErrorMessage(reason, message("ignoreInvitationError")));
    } finally {
      setInviteBusyId(undefined);
    }
  };

  const creation = teamCapabilities?.creation;
  const maxTeams = teamCapabilities?.limits.maxTeamsPerCreator;
  const creationForbidden =
    creation?.canCreate === false && creation.reason === "TEAM_CREATION_FORBIDDEN";
  const creationLimitReached =
    creation?.canCreate === false && creation.reason === "TEAM_CREATION_LIMIT_REACHED";

  return (
    <div className="account-menu" ref={rootRef}>
      {open && (
        <section className="account-menu-popover" id={menuId} aria-label={t("accountMenu")}>
          <header>
            <UserAvatar
              userId={profile.id}
              displayName={profile.displayName}
              className="account-avatar large"
            />
            <span>
              <strong>{profile.displayName}</strong>
              <small>{profile.email}</small>
            </span>
            <button
              type="button"
              className="account-menu-close"
              aria-label={t("closeAccountMenu")}
              onClick={() => setOpen(false)}
            >
              <X size={15} />
            </button>
          </header>
          {canAccessAdmin && (
            <div className="account-menu-section">
              <span>{t("manage")}</span>
              <a
                className="account-menu-admin-link"
                href={adminEntryHref()}
                onClick={() => setOpen(false)}
              >
                <ShieldCheck size={17} />
                <span>
                  <strong>{t("openAdmin")}</strong>
                  <small>{t("adminAccountDescription")}</small>
                </span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </div>
          )}
          {teamsEnabled && (
            <section
              className="account-menu-section account-menu-teams"
              aria-label={t("teamsAndInvitations")}
            >
              {pendingInvitations.length > 0 && (
                <div className="account-menu-pending-block">
                  <div className="account-menu-section-head">
                    <span>{t("pendingInvitations")}</span>
                    <span className="team-badge is-green">
                      {t("invitationCount", pendingInvitations.length)}
                    </span>
                  </div>
                  {inviteError !== undefined && (
                    <div className="account-menu-inline-error" role="alert">
                      {text(inviteError)}
                    </div>
                  )}
                  <div className="account-menu-pending-list">
                    {pendingInvitations.map((inv) => {
                      const busy = inviteBusyId === inv.id;
                      const isFull = inv.status === "team_full";
                      return (
                        <div className="account-pending-invite-card" key={inv.id}>
                          <p>
                            {t(
                              "invitesYouToJoin",
                              inv.inviterDisplayName ?? t("teamOwner"),
                              inv.teamDisplayName,
                              teamRoleLabel(inv.role, t),
                            )}
                          </p>
                          {isFull && (
                            <small className="account-pending-invite-warn">
                              {t("teamAtCapacity")}
                            </small>
                          )}
                          <div className="account-pending-invite-actions">
                            <button
                              type="button"
                              className="team-btn is-brand is-sm"
                              disabled={busy || isFull || onAcceptPendingInvitation === undefined}
                              onClick={() => void handleAcceptInvite(inv.id)}
                            >
                              {busy ? t("processing") : t("acceptAndJoin")}
                            </button>
                            <button
                              type="button"
                              className="team-btn is-sm"
                              disabled={busy || onIgnorePendingInvitation === undefined}
                              onClick={() => void handleIgnoreInvite(inv.id)}
                            >
                              {t("ignore")}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="account-menu-section-head">
                <span>{t("myTeams")}</span>
                <small>{t("teamCount", teams.length)}</small>
              </div>
              {teams.length === 0 ? (
                <p className="account-menu-empty-teams">{t("noTeams")}</p>
              ) : (
                <ul className="account-menu-team-list" aria-label={t("myTeams")}>
                  {teams.map((team) => {
                    const isSelected = team.id === selectedTeamId;
                    return (
                      <li
                        className={`account-menu-team-row${isSelected ? " is-selected" : ""}`}
                        key={team.id}
                      >
                        <button
                          type="button"
                          className="account-menu-team-select"
                          aria-current={isSelected ? "true" : undefined}
                          onClick={() => {
                            setOpen(false);
                            onSelectTeam?.(team.id);
                          }}
                        >
                          <span className="team-monogram" aria-hidden="true">
                            {teamMonogram(team.displayName, t)}
                          </span>
                          <span className="account-menu-team-name" title={team.displayName}>
                            {team.displayName}
                          </span>
                          {isSelected && (
                            <Check
                              size={14}
                              className="account-menu-team-check"
                              aria-hidden="true"
                            />
                          )}
                        </button>
                        {onOpenTeamSettings !== undefined && (
                          <button
                            type="button"
                            className="account-menu-team-settings-btn"
                            title={t("openTeamSettings")}
                            aria-label={t("openNamedTeamSettings", team.displayName)}
                            onClick={() => {
                              setOpen(false);
                              onOpenTeamSettings(team.id);
                            }}
                          >
                            <Settings size={14} />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {onOpenCreateTeam !== undefined && (
                <div className="account-menu-create-team">
                  {creationForbidden ? (
                    <p className="account-menu-create-hint">{t("restrictedTeamCreationHint")}</p>
                  ) : creationLimitReached ? (
                    <>
                      <button type="button" className="account-menu-create-btn" disabled>
                        <Plus size={14} aria-hidden="true" />
                        {t("createTeamAction")}
                      </button>
                      <p className="account-menu-create-hint">
                        {maxTeams !== undefined
                          ? t("teamCreationLimitWithCount", maxTeams)
                          : t("teamCreationLimit")}
                      </p>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="account-menu-create-btn"
                      onClick={() => runAction(onOpenCreateTeam)}
                    >
                      <Plus size={14} aria-hidden="true" />
                      {t("createTeamAction")}
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
          <div className="account-menu-section account-menu-language">
            <div className="account-menu-appearance-row">
              <span className="account-menu-appearance-label">{t("appearanceAndLanguage")}</span>
              <ThemeLanguageSwitch direction="up" />
            </div>
          </div>
          <div className="account-menu-section account-menu-session">
            <button type="button" onClick={() => runAction(onSignOut)}>
              <LogOut size={17} />
              <span>
                <strong>{t("signOut")}</strong>
                <small>{t("signOutDescription")}</small>
              </span>
            </button>
          </div>
        </section>
      )}
      <button
        type="button"
        className="account-menu-trigger"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggleOpen}
        ref={navigationReturnFocusRef}
      >
        <UserAvatar
          userId={profile.id}
          displayName={profile.displayName}
          className="account-avatar"
        />
        <span className="account-menu-copy">
          <strong>{profile.displayName}</strong>
          <small>{profile.email}</small>
        </span>
        {teamsEnabled && pendingInvitations.length > 0 && (
          <span className="account-invite-pill">
            {t("pendingInvitationCount", pendingInvitations.length)}
          </span>
        )}
        {open ? <ChevronUp size={16} /> : <UserRound size={16} />}
      </button>
    </div>
  );
}
