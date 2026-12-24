import type {
  AcceptTeamInvitationResult,
  CreateTeamLinkInvitationResult,
  PendingTeamEmailInvitationDto,
  TeamCapabilities,
  TeamInvitationDto,
  TeamInvitationPreviewDto,
  TeamInvitationProof,
  TeamInviteRole,
  ThreadSearchResponse,
  UserAppFeatures,
} from "@hoox/protocol";
import {
  isPublicUserApp,
  isRunEventPage,
  isUserAppFeatures,
  THREAD_RESOURCE_MISSING_HEADER,
} from "@hoox/protocol";
import { type Message, type MessageKey, message } from "./i18n/message.js";
import { zhCN } from "./i18n/zh-CN.js";
import { readServerEvents } from "./server-events.js";
import {
  PUBLIC_USER_APP_FEATURES_PATH,
  PUBLIC_USER_APP_PATH,
  type PublicUserAppFeaturesResult,
  type PublicUserAppResult,
} from "./user-app-client.js";

export type TeamEmailInvitationDto = Extract<TeamInvitationDto, { readonly kind: "email" }>;

export type {
  AcceptTeamInvitationResult,
  CreateTeamLinkInvitationResult,
  PendingTeamEmailInvitationDto,
  PublicUserAppFeaturesResult,
  TeamCapabilities,
  TeamInvitationDto,
  TeamInvitationPreviewDto,
  TeamInvitationProof,
  TeamInviteRole,
  UserAppFeatures,
};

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
  readonly providers: readonly {
    readonly key: IdentityProviderKey;
    readonly enabled: boolean;
  }[];
  readonly customOidc?: {
    readonly providerId: string;
    readonly displayName: string;
  };
};

export type Thread = {
  readonly id: string;
  readonly tenantId?: string;
  readonly createdByUserId?: string;
  readonly agentDefinitionId?: string;
  readonly title: string;
  readonly status: "active" | "archived";
  readonly hasActiveRun?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type AvailableAgent = {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  readonly avatarRef?: string;
  readonly welcomeMessage?: string;
  readonly suggestedQuestions: readonly string[];
};

export type ScheduledTask = {
  readonly id: string;
  readonly tenantId: string;
  readonly ownerUserId: string;
  readonly sourceThreadId: string;
  readonly targetThreadId: string;
  readonly name: string;
  readonly instruction: string;
  readonly timezone: string;
  readonly rrule?: string;
  readonly status: "active" | "paused" | "completed" | "deleted";
  readonly executing?: boolean;
  readonly overlapPolicy: "coalesce" | "skip";
  readonly nextRunAt?: string;
  readonly lastRunAt?: string;
  readonly currentRevision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type CreateScheduledTaskInput = {
  readonly targetThreadId: string;
  readonly name: string;
  readonly instruction: string;
  readonly firstRunAt: string;
  readonly rrule?: string;
  readonly timezone: string;
  readonly overlapPolicy?: "coalesce" | "skip";
};

export type UpdateScheduledTaskInput =
  | { readonly action: "pause" | "resume" | "delete" }
  | {
      readonly action: "update";
      readonly name?: string;
      readonly instruction?: string;
      readonly firstRunAt?: string;
      readonly rrule?: string | null;
      readonly timezone?: string;
      readonly overlapPolicy?: "coalesce" | "skip";
    };

export type TeamSummary = {
  readonly id: string;
  readonly displayName: string;
  readonly role: "owner" | "admin" | "member";
  readonly joinedAt: string;
};

export type TeamMember = {
  readonly membershipId: string;
  readonly userId: string;
  readonly role: "owner" | "admin" | "member";
  readonly joinedAt: string;
  readonly displayName?: string | null;
  readonly email?: string | null;
  readonly avatarRef?: string | null;
};

export type TeamInvitationPage = {
  readonly items: readonly TeamInvitationDto[];
  readonly nextCursor: string | null;
};

export type PendingTeamInvitationPage = {
  readonly items: readonly PendingTeamEmailInvitationDto[];
  readonly nextCursor: string | null;
};

export type PersonalPersonalization = {
  readonly content: string;
  readonly applyToTeamTasks: boolean;
  readonly version: number;
  readonly updatedAt?: string;
};

export type TeamPersonalization = {
  readonly teamId: string;
  readonly content: string;
  readonly version: number;
  readonly canEdit: boolean;
  readonly updatedAt?: string;
};

/** 节点之前那段过程在事件流里的位置；两个边界都不包含。 */
export type ProcessRange = {
  readonly runId: string;
  readonly attemptId: string;
  readonly after: number;
  readonly before: number;
};

export type Milestone = {
  readonly id: string;
  readonly text: string;
  readonly process?: ProcessRange;
};

export type DisplayPreferences = {
  readonly displayDetail: "detailed" | "milestones" | "result";
};

export type RunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
export type Run = {
  readonly id: string;
  readonly threadId: string;
  readonly status: RunStatus;
  /** Domain Run 仍可为 running，但该 durable 投影证明当前 Attempt 已停止执行。 */
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type RunFeedback = {
  readonly runId: string;
  readonly revisionId: string;
  readonly userId: string;
  readonly rating: "up" | "down";
  readonly comment?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type ThreadInputReceipt = {
  readonly receiptId: string;
  readonly inputSequence: number;
  readonly requestedMode: "auto" | "steer" | "follow_up";
  readonly disposition: "pending_steer" | "steered" | "queued" | "cancelled" | "rejected";
  readonly targetRunId?: string;
  readonly targetTurnId?: string;
  readonly queuedRunId?: string;
  readonly queueSequence?: number;
  readonly appliedContextSequence?: number;
  readonly rejectionCode?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly queuedRun?: Run;
};

export type UploadedResource = {
  readonly resourceId: string;
  readonly versionId: string;
  readonly name: string;
  readonly path: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
};

export type HistoryFile = {
  readonly threadId: string;
  readonly taskName: string;
  readonly resourceId: string;
  readonly versionId: string;
  readonly name: string;
  readonly entryName: string;
  readonly path: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly attachedAt: string;
};

export type HistoryFileTask = {
  readonly threadId: string;
  readonly name: string;
  readonly createdAt: string;
  readonly lastFileAt: string;
  readonly fileCount: number;
  readonly files: readonly HistoryFile[];
};

export type HistoryFilePage = {
  readonly items: readonly HistoryFileTask[];
  readonly range: Readonly<{ activeAfter?: string; activeBefore?: string }>;
  readonly hasMore: boolean;
  readonly hasOlder: boolean;
  readonly next?: Readonly<{ lastFileAt: string; threadId: string }>;
};

export type HistoryFileListOptions = {
  readonly query?: string;
  readonly activeAfter?: string;
  readonly activeBefore?: string;
  readonly before?: Readonly<{ lastFileAt: string; threadId: string }>;
  readonly limit?: number;
};

export type SkillCatalogItem = {
  readonly builtIn?: true;
  readonly canonicalKey: string;
  readonly displayName: string;
  readonly publisher: string;
  readonly description: string;
  readonly recommendedVersion: string;
  readonly versionLabel?: string;
  readonly compatibility: string;
  readonly securityStatus: "verified" | "restricted";
};

export type SkillCatalogPage = {
  readonly items: readonly SkillCatalogItem[];
  readonly nextCursor?: string;
};

export type SkillInstallation = {
  readonly canonicalKey: string;
  readonly displayName: string;
  readonly publisher: string;
  readonly description: string;
  readonly skillVersion: string;
  readonly versionLabel?: string;
  readonly invocationName: string;
  readonly status: "enabled" | "disabled";
  readonly versionToken: number;
  readonly installedAt: string;
  readonly updatedAt: string;
};

export type RunEvent = {
  readonly eventId: string;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly kind: string;
  readonly type: string;
  readonly payload: unknown;
};

export type RunEventPage = {
  readonly attemptId: string | undefined;
  readonly items: readonly RunEvent[];
  readonly hasMore?: boolean;
};

export type ThreadContextAttachment = Pick<
  UploadedResource,
  "resourceId" | "versionId" | "name" | "mediaType" | "sizeBytes"
>;

export type ThreadContextMessage = {
  readonly sequence: number;
  readonly runId?: string;
  readonly role: "user" | "assistant" | "runtime";
  readonly text: string;
  readonly attachments?: readonly ThreadContextAttachment[];
  readonly phase?: "commentary" | "final_answer";
  /** 按过程时间排序；旧消息与无节点的回复没有该字段。 */
  readonly milestones?: readonly Milestone[];
  /** 这条回复做过工具调用，有过程可读。 */
  readonly hasProcess?: boolean;
  /** 服务端按工具调用顺序推断的最终回复；同一段有 `final_answer` 时以后者为准。 */
  readonly finalReply?: boolean;
  readonly createdAt: string;
};

export type ThreadContinuityStatus = {
  readonly queueDepth: number;
  readonly contextSequence: number;
  readonly compactionWindow: number;
  readonly sandboxState?: "running" | "pausing" | "paused" | "resuming" | "terminated" | "unknown";
};

export const EVENT_PAGE_LIMIT = 100;

/** 原生浏览器 fetch 必须由 Window/globalThis 作为 receiver 调用，不能直接存成实例方法。 */
const defaultFetcher: typeof fetch = (input, init) => globalThis.fetch(input, init);

export type Artifact = {
  readonly resourceVersionId?: string;
  readonly id: string;
  readonly name: string;
  readonly status: "publishing" | "published" | "failed";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mediaType?: string;
  readonly sizeBytes?: number;
};

export type ArtifactPreview =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "url"; readonly url: string };

type Envelope<T> = { readonly version: "v1"; readonly requestId: string; readonly data: T };
type ErrorEnvelope = {
  readonly error?: {
    readonly message?: string;
    readonly code?: string;
    readonly retryable?: boolean;
  };
};

export class ApiError extends Error {
  readonly copy: Message | undefined;

  constructor(
    detail: string | Message,
    readonly status: number,
    readonly retryable: boolean,
    readonly code?: string,
  ) {
    super(typeof detail === "string" ? detail : (detail.chinese ?? zhCN[detail.key]));
    this.copy = typeof detail === "string" ? undefined : detail;
    this.name = "ApiError";
  }
}

const apiErrorKeys: Readonly<Record<string, MessageKey>> = {
  UNAUTHORIZED: "signInRequired",
  NOT_AUTHORIZED: "signInRequired",
  SESSION_EXPIRED: "signInRequired",
  FORBIDDEN: "permissionDenied",
  OWNERSHIP_MISMATCH: "permissionDenied",
  NOT_FOUND: "notFound",
  BAD_REQUEST: "invalidRequest",
  INVALID_REQUEST: "invalidRequest",
  INVALID_ARGUMENT: "invalidRequest",
  CONFLICT: "operationConflict",
  INVALID_STATE: "operationConflict",
  AGENT_BOUND_TO_USER_APP: "operationConflict",
  USER_APP_FEATURE_SETTINGS_CONFLICT: "operationConflict",
  INTERNAL: "requestError",
  INVALID_STATE_TRANSITION: "operationConflict",
  VERSION_CONFLICT: "operationConflict",
  TRANSACTION_OUTCOME_UNKNOWN: "outcomeUnknown",
  OUTCOME_UNKNOWN: "outcomeUnknown",
  RATE_LIMITED: "rateLimited",
  TOO_MANY_REQUESTS: "rateLimited",
  PAYLOAD_TOO_LARGE: "uploadSizeLimit",
  UNSUPPORTED_MEDIA_TYPE: "unsupportedFile",
  UNSUPPORTED_PREVIEW: "previewSizeOrFormatLimit",
  PREVIEW_BUDGET_EXCEEDED: "previewSizeOrFormatLimit",
  DEPENDENCY_UNAVAILABLE: "serviceUnavailable",
  DEPENDENCY_FAILURE: "serviceUnavailable",
  UNAVAILABLE: "serviceUnavailable",
  AGENT_REVISION_UNAVAILABLE: "serviceUnavailable",
  AGENT_REVOKED: "serviceUnavailable",
  FEATURE_DISABLED: "featureDisabled",
  TEAM_CREATION_FORBIDDEN: "teamCreationForbidden",
  TEAM_CREATION_LIMIT_REACHED: "teamCreationLimitError",
  TEAM_MEMBER_LIMIT_REACHED: "teamMemberLimitError",
  TEAM_LAST_OWNER: "lastTeamOwnerError",
  TEAM_EMAIL_INVITES_UNAVAILABLE: "emailInvitationsUnavailableError",
  TEAM_INVITATION_EXPIRED: "invitationExpiredError",
  TEAM_INVITATION_REVOKED: "invitationRevokedError",
  INVALID_EMAIL_OR_PASSWORD: "invalidCredentials",
  USER_ALREADY_EXISTS: "emailAlreadyRegistered",
  EMAIL_NOT_VERIFIED: "verifyEmailFirst",
  INVALID_OTP: "invalidVerificationCode",
  OTP_EXPIRED: "invalidVerificationCode",
};

export function apiErrorCopy(reason: unknown, fallback: MessageKey): Message {
  if (!(reason instanceof ApiError)) return message(fallback);
  const code = reason.code;
  if (typeof code === "string" && Object.hasOwn(apiErrorKeys, code)) {
    return { key: apiErrorKeys[code] ?? "requestError", chinese: reason.message };
  }
  return reason.copy ?? { key: "requestError", chinese: reason.message };
}

class MissingThreadResourceError extends ApiError {}

function createKey(): string {
  return crypto.randomUUID();
}

function envelope<T>(value: unknown): T {
  if (typeof value !== "object" || value === null || !("data" in value)) {
    throw new ApiError(message("invalidServiceResponse"), 502, true);
  }
  return (value as Envelope<T>).data;
}

function asArray(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "object" && value !== null && "items" in value) {
    const items = (value as { readonly items?: unknown }).items;
    return Array.isArray(items) ? items : [];
  }
  return [];
}

/** 团队邀请列表的游标分页参数；未传入的键不出现在查询串中。 */
function pageQuerySuffix(options: { readonly cursor?: string; readonly limit?: number }): string {
  const query = new URLSearchParams();
  if (options.cursor !== undefined) query.set("cursor", options.cursor);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  return query.size === 0 ? "" : `?${query.toString()}`;
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

export class RuntimeApi {
  private activeTenantId: string | undefined;
  private accessToken: string | undefined;
  private sessionInvalidationHandler: (() => void) | undefined;
  private readonly pendingLinkKeys = new Map<string, string>();

  constructor(
    private readonly fetcher: typeof fetch = defaultFetcher,
    private readonly baseUrl = "/api",
  ) {}

  setAccessToken(accessToken: string | undefined): void {
    this.accessToken = accessToken;
  }

  setSessionInvalidationHandler(handler: (() => void) | undefined): void {
    this.sessionInvalidationHandler = handler;
  }

  setTenantId(tenantId: string | undefined): void {
    this.activeTenantId = tenantId;
  }

  getTenantId(): string | undefined {
    return this.activeTenantId;
  }

  private async fetchWithSession(url: string, init: RequestInit & { headers: Headers }) {
    const token = this.accessToken;
    const response = await this.fetcher(url, init);
    // 迟到的旧凭据响应不能结束新会话；登录、注册等未带 Bearer 的 401 保持原语义。
    if (
      response.status === 401 &&
      token !== undefined &&
      this.accessToken === token &&
      init.headers.get("Authorization") === `Bearer ${token}` &&
      !init.signal?.aborted
    ) {
      this.sessionInvalidationHandler?.();
    }
    return response;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    tenantId: string | null | undefined = this.activeTenantId,
    authenticated = true,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (authenticated && this.accessToken !== undefined) {
      headers.set("Authorization", `Bearer ${this.accessToken}`);
    }
    headers.set("Accept", "application/json");
    if (tenantId !== undefined && tenantId !== null) headers.set("X-Tenant-ID", tenantId);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(init.method ?? "GET") &&
      !headers.has("Idempotency-Key")
    ) {
      headers.set("Idempotency-Key", createKey());
    }
    let response: Response;
    try {
      response = await this.fetchWithSession(`${this.baseUrl}${path}`, { ...init, headers });
    } catch {
      throw new ApiError(message("runtimeUnreachable"), 0, true);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = body as ErrorEnvelope | undefined;
      const ResponseError =
        response.status === 404 &&
        error?.error?.code === "NOT_FOUND" &&
        response.headers.get(THREAD_RESOURCE_MISSING_HEADER) === "1"
          ? MissingThreadResourceError
          : ApiError;
      throw new ResponseError(
        error?.error?.message ?? message("requestError"),
        response.status,
        error?.error?.retryable ?? response.status >= 500,
        error?.error?.code,
      );
    }
    return envelope<T>(body);
  }

  private async betterAuthRequest<T>(path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}/api/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(message("identityServiceUnreachable"), 0, true);
    }
    const value: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = record(value);
      throw new ApiError(
        typeof error?.message === "string" ? error.message : message("identityVerificationError"),
        response.status,
        response.status >= 500,
        typeof error?.code === "string" ? error.code : undefined,
      );
    }
    return value as T;
  }

  getIdentityConfiguration(): Promise<IdentityAuthConfiguration> {
    return this.request("/v1/auth/config", {}, null, false);
  }

  exchangeIdentitySession(): Promise<AccountSession> {
    return this.request("/v1/auth/exchange", { method: "POST" }, null, false);
  }

  async signUpWithEmail(input: {
    readonly displayName: string;
    readonly email: string;
    readonly password: string;
  }): Promise<
    | AccountSession
    | {
        readonly emailVerificationRequired: true;
        readonly emailVerificationCodeSent: boolean;
      }
  > {
    try {
      const result = await this.betterAuthRequest<{ readonly token?: unknown }>("/sign-up/email", {
        name: input.displayName,
        email: input.email,
        password: input.password,
      });
      if (result.token === null) {
        return { emailVerificationRequired: true, emailVerificationCodeSent: true };
      }
      return this.exchangeIdentitySession();
    } catch (signUpError) {
      // SMTP 在用户落库后失败或反向代理提前超时时，使用原密码确认账号已进入待验证态，
      // 避免把可恢复的部分成功错误呈现为“注册失败”并诱导用户反复创建账号。
      try {
        await this.betterAuthRequest("/sign-in/email", {
          email: input.email,
          password: input.password,
        });
      } catch (signInError) {
        if (
          signInError instanceof ApiError &&
          signInError.status === 403 &&
          signInError.code === "EMAIL_NOT_VERIFIED"
        ) {
          return { emailVerificationRequired: true, emailVerificationCodeSent: false };
        }
      }
      throw signUpError;
    }
  }

  async resendEmailVerificationOtp(email: string): Promise<void> {
    await this.betterAuthRequest("/email-otp/send-verification-otp", {
      email,
      type: "email-verification",
    });
  }

  async verifyEmailOtp(email: string, otp: string): Promise<AccountSession> {
    await this.betterAuthRequest("/email-otp/verify-email", { email, otp });
    return this.exchangeIdentitySession();
  }

  async signInWithEmail(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<AccountSession> {
    try {
      await this.betterAuthRequest("/sign-in/email", input);
      return this.exchangeIdentitySession();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      return this.request(
        "/v1/installation/login",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
        null,
        false,
      );
    }
  }

  async beginSocialSignIn(provider: SocialSignInProviderKey, callbackURL: string): Promise<string> {
    const result = await this.betterAuthRequest<{ readonly url?: unknown }>("/sign-in/social", {
      provider,
      callbackURL,
      disableRedirect: true,
    });
    if (typeof result.url !== "string")
      throw new ApiError(message("missingIdentityRedirect"), 502, true);
    const url = new URL(result.url);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new ApiError(message("unsafeIdentityRedirect"), 502, false);
    }
    return url.href;
  }

  async sendPhoneOtp(phoneNumber: string): Promise<void> {
    await this.betterAuthRequest("/phone-number/send-otp", { phoneNumber });
  }

  async verifyPhoneOtp(phoneNumber: string, code: string): Promise<AccountSession> {
    await this.betterAuthRequest("/phone-number/verify", { phoneNumber, code });
    return this.exchangeIdentitySession();
  }

  registerAccount(input: {
    readonly displayName: string;
    readonly email: string;
    readonly password: string;
  }): Promise<AccountSession> {
    return this.request(
      "/v1/auth/register",
      { method: "POST", body: JSON.stringify(input) },
      null,
      false,
    );
  }

  loginAccount(input: {
    readonly email: string;
    readonly password: string;
  }): Promise<AccountSession> {
    return this.request(
      "/v1/auth/login",
      { method: "POST", body: JSON.stringify(input) },
      null,
      false,
    );
  }

  getCurrentAccount(): Promise<AccountProfile> {
    return this.request("/v1/auth/me", {}, null);
  }

  async logoutAccount(): Promise<void> {
    const results = await Promise.allSettled([
      this.request<{ readonly loggedOut: true }>("/v1/auth/logout", { method: "POST" }, null),
      this.betterAuthRequest("/sign-out", {}),
    ]);
    if (results.every((result) => result.status === "rejected")) {
      throw results[0]?.status === "rejected" ? results[0].reason : new Error("LOGOUT_FAILED");
    }
  }

  async listThreads(): Promise<readonly Thread[]> {
    return this.listThreadsForTenant(this.activeTenantId);
  }

  async listThreadsForTenant(tenantId: string | undefined): Promise<readonly Thread[]> {
    return asArray(
      await this.request<unknown>("/v1/threads?limit=100", {}, tenantId ?? null),
    ) as readonly Thread[];
  }

  async listTeams(): Promise<readonly TeamSummary[]> {
    return asArray(await this.request<unknown>("/v1/me/teams", {}, null)) as readonly TeamSummary[];
  }

  getPersonalPersonalization(): Promise<PersonalPersonalization> {
    return this.request("/v1/me/personalization", {}, null);
  }

  updatePersonalPersonalization(input: {
    readonly content: string;
    readonly applyToTeamTasks: boolean;
    readonly expectedVersion: number;
  }): Promise<PersonalPersonalization> {
    return this.request(
      "/v1/me/personalization",
      { method: "PUT", body: JSON.stringify(input) },
      null,
    );
  }

  getDisplayPreferences(): Promise<DisplayPreferences> {
    return this.request("/v1/me/display-preferences", {}, null);
  }

  updateDisplayPreferences(input: DisplayPreferences): Promise<DisplayPreferences> {
    return this.request(
      "/v1/me/display-preferences",
      { method: "PUT", body: JSON.stringify(input) },
      null,
    );
  }

  getTeamPersonalization(teamId: string): Promise<TeamPersonalization> {
    return this.request(`/v1/teams/${encodeURIComponent(teamId)}/personalization`, {}, teamId);
  }

  updateTeamPersonalization(
    teamId: string,
    input: { readonly content: string; readonly expectedVersion: number },
  ): Promise<TeamPersonalization> {
    return this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/personalization`,
      { method: "PUT", body: JSON.stringify(input) },
      teamId,
    );
  }

  createTeam(displayName: string): Promise<TeamSummary> {
    return this.request(
      "/v1/teams",
      {
        method: "POST",
        body: JSON.stringify({ displayName }),
      },
      null,
    );
  }

  async listTeamMembers(teamId: string): Promise<readonly TeamMember[]> {
    return asArray(
      await this.request<unknown>(
        `/v1/teams/${encodeURIComponent(teamId)}/members`,
        { cache: "no-store" },
        teamId,
      ),
    ) as readonly TeamMember[];
  }

  renameTeam(teamId: string, displayName: string): Promise<TeamSummary> {
    return this.request(
      `/v1/teams/${encodeURIComponent(teamId)}`,
      { method: "PATCH", body: JSON.stringify({ displayName }) },
      teamId,
    );
  }

  async leaveTeam(teamId: string): Promise<void> {
    await this.request(`/v1/teams/${encodeURIComponent(teamId)}/leave`, { method: "POST" }, teamId);
  }

  changeTeamMemberRole(
    teamId: string,
    userId: string,
    role: TeamMember["role"],
  ): Promise<TeamMember> {
    return this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ role }) },
      teamId,
    );
  }

  async removeTeamMember(teamId: string, userId: string): Promise<void> {
    await this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
      teamId,
    );
  }

  async dissolveTeam(teamId: string): Promise<void> {
    await this.request(`/v1/teams/${encodeURIComponent(teamId)}`, { method: "DELETE" }, teamId);
  }

  async getTeamCapabilities(): Promise<TeamCapabilities | undefined> {
    try {
      return await this.request<TeamCapabilities>(
        "/v1/me/team-capabilities",
        { cache: "no-store" },
        null,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  /**
   * 结果未知（断网、网关或服务端 5xx）时保留幂等键，重试不会再多出一条有效链接。
   * 若上次其实已写入，重放结果不含令牌：撤销那条看不到地址的链接后重新生成。
   */
  async createTeamLinkInvitation(
    teamId: string,
    role: TeamInviteRole,
  ): Promise<CreateTeamLinkInvitationResult & { readonly replacedInvitationId?: string }> {
    const slot = JSON.stringify([teamId, role]);
    const pendingKey = this.pendingLinkKeys.get(slot);
    const key = pendingKey ?? createKey();
    this.pendingLinkKeys.set(slot, key);
    let result: CreateTeamLinkInvitationResult;
    try {
      result = await this.request<CreateTeamLinkInvitationResult>(
        `/v1/teams/${encodeURIComponent(teamId)}/invitations`,
        {
          method: "POST",
          cache: "no-store",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify({ role }),
        },
        teamId,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        this.pendingLinkKeys.delete(slot);
      }
      throw error;
    }
    if (pendingKey !== undefined && !result.token) {
      await this.revokeTeamInvitation(teamId, result.invitation.id);
      this.pendingLinkKeys.delete(slot);
      return {
        ...(await this.createTeamLinkInvitation(teamId, role)),
        replacedInvitationId: result.invitation.id,
      };
    }
    this.pendingLinkKeys.delete(slot);
    return result;
  }

  listTeamInvitations(
    teamId: string,
    options: { readonly cursor?: string; readonly limit?: number } = {},
  ): Promise<TeamInvitationPage> {
    return this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/invitations${pageQuerySuffix(options)}`,
      { cache: "no-store" },
      teamId,
    );
  }

  async revokeTeamInvitation(teamId: string, inviteId: string): Promise<void> {
    await this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(inviteId)}`,
      { method: "DELETE", cache: "no-store" },
      teamId,
    );
  }

  createTeamEmailInvitation(
    teamId: string,
    input: { readonly email: string; readonly role: TeamInviteRole },
  ): Promise<TeamEmailInvitationDto> {
    return this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/email-invitations`,
      {
        method: "POST",
        cache: "no-store",
        body: JSON.stringify(input),
      },
      teamId,
    );
  }

  resendTeamEmailInvitation(teamId: string, inviteId: string): Promise<TeamEmailInvitationDto> {
    return this.request(
      `/v1/teams/${encodeURIComponent(teamId)}/email-invitations/${encodeURIComponent(inviteId)}/resend`,
      { method: "POST", cache: "no-store" },
      teamId,
    );
  }

  listPendingTeamInvitations(
    options: { readonly cursor?: string; readonly limit?: number } = {},
  ): Promise<PendingTeamInvitationPage> {
    return this.request(
      `/v1/me/team-invitations${pageQuerySuffix(options)}`,
      { cache: "no-store" },
      null,
    );
  }

  previewTeamInvitation(proof: TeamInvitationProof): Promise<TeamInvitationPreviewDto> {
    return this.request(
      "/v1/team-invitations/preview",
      {
        method: "POST",
        cache: "no-store",
        body: JSON.stringify(proof),
      },
      null,
    );
  }

  acceptTeamInvitation(proof: TeamInvitationProof): Promise<AcceptTeamInvitationResult> {
    return this.request(
      "/v1/team-invitations/accept",
      {
        method: "POST",
        cache: "no-store",
        body: JSON.stringify(proof),
      },
      null,
    );
  }

  async ignoreTeamEmailInvitation(inviteId: string): Promise<void> {
    await this.request(
      "/v1/team-invitations/ignore",
      {
        method: "POST",
        cache: "no-store",
        body: JSON.stringify({ inviteId }),
      },
      null,
    );
  }
  /** tenantId 传 null 表示个人空间，省略表示当前空间。 */
  getThread(threadId: string, tenantId?: string | null): Promise<Thread> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}`,
      {},
      tenantId === undefined ? this.activeTenantId : tenantId,
    );
  }

  /** 搜索范围由服务端按个人身份决定，因此不携带当前团队。 */
  searchThreads(query: string, signal?: AbortSignal): Promise<ThreadSearchResponse> {
    return this.request(
      "/v1/user-app/threads/search",
      {
        method: "POST",
        body: JSON.stringify({ q: query, limit: 20 }),
        ...(signal === undefined ? {} : { signal }),
      },
      null,
    );
  }

  async listHistoryFiles(options: HistoryFileListOptions = {}): Promise<HistoryFilePage> {
    return this.listHistoryFilesForTenant(this.activeTenantId, options);
  }

  async listHistoryFilesForTenant(
    tenantId: string | undefined,
    options: HistoryFileListOptions = {},
  ): Promise<HistoryFilePage> {
    const query = new URLSearchParams();
    if (options.query?.trim()) query.set("q", options.query.trim());
    if (options.activeAfter !== undefined) query.set("activeAfter", options.activeAfter);
    if (options.activeBefore !== undefined) query.set("activeBefore", options.activeBefore);
    if (options.before !== undefined) {
      query.set("beforeLastFileAt", options.before.lastFileAt);
      query.set("beforeThreadId", options.before.threadId);
    }
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    const suffix = query.size === 0 ? "" : `?${query.toString()}`;
    return this.request<HistoryFilePage>(`/v1/me/history-files${suffix}`, {}, tenantId ?? null);
  }

  async downloadHistoryFile(file: Pick<HistoryFile, "resourceId" | "versionId">): Promise<string> {
    return this.downloadHistoryFileForTenant(this.activeTenantId, file);
  }

  async previewHistoryFile(file: Pick<HistoryFile, "resourceId" | "versionId">): Promise<string> {
    const data = await this.request<unknown>(
      `/v1/me/history-files/${encodeURIComponent(file.resourceId)}/versions/${encodeURIComponent(file.versionId)}/preview`,
    );
    const candidate = record(data)?.url;
    if (typeof candidate === "string") return candidate;
    throw new ApiError(message("invalidHistoryImageUrl"), 502, true);
  }

  async downloadHistoryFileForTenant(
    tenantId: string | undefined,
    file: Pick<HistoryFile, "resourceId" | "versionId">,
  ): Promise<string> {
    const data = await this.request<unknown>(
      `/v1/me/history-files/${encodeURIComponent(file.resourceId)}/versions/${encodeURIComponent(file.versionId)}/download`,
      {},
      tenantId ?? null,
    );
    const candidate = record(data)?.url;
    if (typeof candidate === "string") return candidate;
    throw new ApiError(message("invalidHistoryFileUrl"), 502, true);
  }

  async listScheduledTasks(): Promise<readonly ScheduledTask[]> {
    return asArray(await this.request<unknown>("/v1/automations")) as readonly ScheduledTask[];
  }

  createScheduledTask(input: CreateScheduledTaskInput): Promise<ScheduledTask> {
    return this.request("/v1/automations", { method: "POST", body: JSON.stringify(input) });
  }

  updateScheduledTask(taskId: string, input: UpdateScheduledTaskInput): Promise<ScheduledTask> {
    return this.request(`/v1/automations/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  }

  async listSkills(query = ""): Promise<SkillCatalogPage> {
    const suffix = query.trim().length === 0 ? "" : `?q=${encodeURIComponent(query.trim())}`;
    return this.request<SkillCatalogPage>(`/v1/skills${suffix}`);
  }

  async listInstalledSkills(): Promise<readonly SkillInstallation[]> {
    return asArray(await this.request<unknown>("/v1/me/skills")) as readonly SkillInstallation[];
  }

  async installSkill(canonicalKey: string, invocationName: string): Promise<SkillInstallation> {
    return this.request<SkillInstallation>(`/v1/me/skills/${encodeURIComponent(canonicalKey)}`, {
      method: "PUT",
      body: JSON.stringify({ version: "recommended", invocationName }),
    });
  }

  async setSkillEnabled(
    installation: SkillInstallation,
    enabled: boolean,
  ): Promise<SkillInstallation> {
    return this.request<SkillInstallation>(
      `/v1/me/skills/${encodeURIComponent(installation.canonicalKey)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersionToken: installation.versionToken,
          enabled,
        }),
      },
    );
  }

  async uninstallSkill(installation: SkillInstallation): Promise<void> {
    await this.request(
      `/v1/me/skills/${encodeURIComponent(installation.canonicalKey)}?expectedVersionToken=${installation.versionToken}`,
      { method: "DELETE" },
    );
  }
  /**
   * 读取 Thread 在本次服务端快照中的最新 Run 窗口；它不是跨写入可续接的历史分页。
   * 恢复入口通常只需 limit=1，随后仍须分别按该 Run 拉取最新 Attempt 的事件和 Artifact。
   */
  async listLatestRuns(threadId: string, limit = 1): Promise<readonly Run[]> {
    return asArray(
      await this.request<unknown>(
        `/v1/threads/${encodeURIComponent(threadId)}/runs?limit=${limit}`,
      ),
    ) as readonly Run[];
  }
  async listThreadContext(threadId: string): Promise<readonly ThreadContextMessage[] | undefined> {
    const tenantId = this.activeTenantId ?? null;
    const items: ThreadContextMessage[] = [];
    let after = 0;
    for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
      let data: unknown;
      try {
        data = await this.request<unknown>(
          `/v1/threads/${encodeURIComponent(threadId)}/context?after=${after}&limit=500`,
          {},
          tenantId,
        );
      } catch (error) {
        if (error instanceof MissingThreadResourceError) return undefined;
        throw error;
      }
      const page = record(data);
      const incoming = asArray(data).filter(isThreadContextMessage);
      items.push(...incoming);
      if (page?.hasMore !== true) return items;
      const next = incoming.at(-1)?.sequence;
      if (next === undefined || next <= after)
        throw new ApiError(message("stalledThreadHistoryCursor"), 502, true);
      after = next;
    }
    throw new ApiError(message("threadHistoryTooLong"), 422, false);
  }
  async getThreadContinuity(threadId: string): Promise<ThreadContinuityStatus | undefined> {
    try {
      const value = await this.request<unknown>(
        `/v1/threads/${encodeURIComponent(threadId)}/continuity`,
      );
      return isThreadContinuityStatus(value) ? value : undefined;
    } catch (error) {
      if (error instanceof MissingThreadResourceError) return undefined;
      throw error;
    }
  }
  async getPublicUserApp(): Promise<PublicUserAppResult> {
    try {
      const raw = await this.request<unknown>(
        PUBLIC_USER_APP_PATH,
        { cache: "no-store" },
        null,
        false,
      );
      if (!isPublicUserApp(raw)) throw new ApiError(message("invalidAppSettings"), 502, true);
      return { status: "enabled", agent: raw.agent };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && error.code === "NOT_FOUND") {
        return { status: "disabled" };
      }
      throw error;
    }
  }
  async getPublicUserAppFeatures(): Promise<PublicUserAppFeaturesResult> {
    try {
      const raw = await this.request<unknown>(
        PUBLIC_USER_APP_FEATURES_PATH,
        { cache: "no-store" },
        null,
        false,
      );
      if (!isUserAppFeatures(raw)) throw new ApiError(message("invalidAppFeatures"), 502, true);
      return { status: "ready", features: raw };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return { status: "unavailable" };
      }
      throw error;
    }
  }
  listAvailableAgents(
    tenantId: string | undefined = this.activeTenantId,
  ): Promise<readonly AvailableAgent[]> {
    return this.request<Readonly<{ items: readonly AvailableAgent[] }>>(
      "/v1/agents",
      {},
      tenantId ?? null,
    ).then((result) => result.items);
  }
  createThread(title: string, agentDefinitionId?: string): Promise<Thread> {
    return this.request("/v1/threads", {
      method: "POST",
      body: JSON.stringify({
        title,
        ...(agentDefinitionId === undefined ? {} : { agentDefinitionId }),
      }),
    });
  }
  forkThread(threadId: string, targetTeamId?: string): Promise<Thread> {
    return this.request(`/v1/threads/${encodeURIComponent(threadId)}/forks`, {
      method: "POST",
      body: JSON.stringify(targetTeamId === undefined ? {} : { targetTeamId }),
    });
  }

  importTeamFile(
    sourceTeamId: string,
    file: Pick<HistoryFile, "resourceId" | "versionId">,
  ): Promise<UploadedResource> {
    return this.request("/v1/me/team-files/import", {
      method: "POST",
      body: JSON.stringify({ sourceTeamId, ...file }),
    });
  }
  archiveThread(threadId: string): Promise<Thread> {
    return this.archiveThreadForTenant(threadId, this.activeTenantId);
  }

  archiveThreadForTenant(threadId: string, tenantId: string | undefined): Promise<Thread> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}`,
      { method: "DELETE" },
      tenantId ?? null,
    );
  }

  renamePersonalThread(threadId: string, title: string): Promise<Thread> {
    return this.renamePersonalThreadForTenant(threadId, title, this.activeTenantId);
  }

  renamePersonalThreadForTenant(
    threadId: string,
    title: string,
    tenantId: string | undefined,
  ): Promise<Thread> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}`,
      { method: "PATCH", body: JSON.stringify({ title }) },
      tenantId ?? null,
    );
  }
  submitThreadInput(
    threadId: string,
    input: string,
    expectedRunId?: string,
    attachments: readonly Pick<UploadedResource, "resourceId" | "versionId">[] = [],
    fileReferences: readonly import("@hoox/protocol/file-references").FileReference[] = [],
    idempotencyKey = createKey(),
  ): Promise<ThreadInputReceipt> {
    return this.request(`/v1/threads/${encodeURIComponent(threadId)}/inputs`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({
        input,
        mode: "auto",
        ...(fileReferences.length === 0 ? {} : { fileReferences }),
        ...(expectedRunId === undefined ? {} : { expectedRunId }),
        ...(attachments.length === 0
          ? {}
          : {
              attachments: attachments.map(({ resourceId, versionId }) => ({
                resourceId,
                versionId,
              })),
            }),
      }),
    });
  }
  async uploadResource(file: File, idempotencyKey = createKey()): Promise<UploadedResource> {
    const headers = new Headers({
      Accept: "application/json",
      "Content-Type": "application/octet-stream",
      "Idempotency-Key": idempotencyKey,
      "X-File-Name": encodeURIComponent(file.name),
      "X-File-Media-Type": file.type || "application/octet-stream",
    });
    if (this.accessToken !== undefined) headers.set("Authorization", `Bearer ${this.accessToken}`);
    if (this.activeTenantId !== undefined) headers.set("X-Tenant-ID", this.activeTenantId);
    let response: Response;
    try {
      response = await this.fetchWithSession(`${this.baseUrl}/v1/resources/uploads`, {
        method: "POST",
        headers,
        body: await file.arrayBuffer(),
      });
    } catch {
      throw new ApiError(message("uploadConnectionError"), 0, true);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = body as ErrorEnvelope | undefined;
      throw new ApiError(
        error?.error?.message ?? message("uploadFileError"),
        response.status,
        error?.error?.retryable ?? response.status >= 500,
        error?.error?.code,
      );
    }
    return envelope<UploadedResource>(body);
  }
  async readArtifactContent(
    source: import("@hoox/protocol/file-references").FileSource,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer> {
    const headers = new Headers();
    if (this.accessToken !== undefined) headers.set("Authorization", `Bearer ${this.accessToken}`);
    if (this.activeTenantId !== undefined) headers.set("X-Tenant-ID", this.activeTenantId);
    const path = `/v1/threads/${encodeURIComponent(source.threadId)}/runs/${encodeURIComponent(source.runId)}/artifacts/${encodeURIComponent(source.artifactId)}/content`;
    const response = await this.fetchWithSession(`${this.baseUrl}${path}`, {
      headers,
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) {
      const error: ErrorEnvelope | undefined = await response.json().catch(() => undefined);
      throw new ApiError(
        response.status === 422 ? message("previewSizeOrFormatLimit") : message("readFileError"),
        response.status,
        response.status >= 500,
        error?.error?.code,
      );
    }
    if (response.headers.get("x-resource-version-id") !== source.versionId)
      throw new ApiError(message("fileReferenceVersionMismatch"), 409, false);
    return response.arrayBuffer();
  }
  getThreadInputReceipt(threadId: string, receiptId: string): Promise<ThreadInputReceipt> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}/inputs/${encodeURIComponent(receiptId)}`,
    );
  }
  getRun(threadId: string, runId: string): Promise<Run> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}`,
    );
  }
  cancelRun(threadId: string, runId: string): Promise<Run> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}`,
      {
        method: "DELETE",
      },
    );
  }
  getRunFeedback(threadId: string, runId: string): Promise<{ feedback: RunFeedback | null }> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/feedback`,
    );
  }
  putRunFeedback(
    threadId: string,
    runId: string,
    rating: "up" | "down",
    comment?: string,
  ): Promise<{ feedback: RunFeedback }> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/feedback`,
      {
        method: "PUT",
        body: JSON.stringify({ rating, ...(comment === undefined ? {} : { comment }) }),
      },
    );
  }
  deleteRunFeedback(threadId: string, runId: string): Promise<{ feedback: null }> {
    return this.request(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/feedback`,
      { method: "DELETE" },
    );
  }
  async listEvents(
    threadId: string,
    runId: string,
    after = -1,
    limit = EVENT_PAGE_LIMIT,
  ): Promise<RunEventPage> {
    const data = await this.request<unknown>(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/events?after=${after}&limit=${limit}`,
    );
    if (!isRunEventPage(data)) throw new ApiError(message("invalidEventPage"), 502, true);
    return { ...data, attemptId: data.attemptId };
  }
  /** 使用请求头认证的 SSE；游标只在当前 Attempt 有效，EOF 不能冒充正常完成。 */
  async streamEvents(
    threadId: string,
    runId: string,
    cursor: { readonly after: number; readonly attemptId: string | undefined },
    signal: AbortSignal,
    onFrame: (page: RunEventPage, run: Run) => void,
  ): Promise<"settled" | "renew"> {
    const headers = new Headers({ Accept: "text/event-stream" });
    if (this.accessToken !== undefined) headers.set("Authorization", `Bearer ${this.accessToken}`);
    if (this.activeTenantId !== undefined) headers.set("X-Tenant-ID", this.activeTenantId);
    const query = new URLSearchParams({ after: String(cursor.after) });
    if (cursor.attemptId !== undefined) query.set("attemptId", cursor.attemptId);
    const response = await this.fetchWithSession(
      `${this.baseUrl}/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/events/stream?${query}`,
      { headers, signal },
    );
    if (!response.ok) {
      const error: ErrorEnvelope | undefined = await response.json().catch(() => undefined);
      throw new ApiError(
        message("readStreamError"),
        response.status,
        response.status >= 500,
        error?.error?.code,
      );
    }
    if (
      !response.headers.get("content-type")?.startsWith("text/event-stream") ||
      response.body === null
    ) {
      throw new ApiError(message("invalidStreamProtocol"), 502, true);
    }
    for await (const frame of readServerEvents(response.body)) {
      if (signal.aborted) throw signal.reason;
      const value = record(frame.data);
      if (frame.event === "end" && (value?.reason === "settled" || value?.reason === "renew"))
        return value.reason;
      if (frame.event !== "run-events") continue;
      const page = value?.page;
      const run = record(value?.run);
      if (
        !isRunEventPage(page) ||
        typeof page.hasMore !== "boolean" ||
        run?.id !== runId ||
        run.threadId !== threadId ||
        !["queued", "running", "waiting", "succeeded", "failed", "cancelled"].includes(
          String(run.status),
        )
      ) {
        throw new ApiError(message("invalidStreamFrame"), 502, true);
      }
      onFrame({ ...page, attemptId: page.attemptId }, run as Run);
    }
    throw new ApiError(message("streamInterrupted"), 0, true);
  }
  async listArtifacts(threadId: string, runId: string): Promise<readonly Artifact[]> {
    const data = await this.request<unknown>(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/artifacts`,
    );
    return asArray(data) as readonly Artifact[];
  }
  async downloadArtifact(threadId: string, runId: string, artifactId: string): Promise<string> {
    const data = await this.request<unknown>(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/download`,
    );
    if (typeof data === "object" && data !== null) {
      const candidate =
        (data as { readonly url?: unknown; readonly downloadUrl?: unknown }).url ??
        (data as { readonly downloadUrl?: unknown }).downloadUrl;
      if (typeof candidate === "string") return candidate;
    }
    throw new ApiError(message("invalidDownloadUrl"), 502, true);
  }
  async previewArtifact(
    threadId: string,
    runId: string,
    artifactId: string,
  ): Promise<ArtifactPreview> {
    const data = await this.request<unknown>(
      `/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/preview`,
    );
    if (typeof data === "object" && data !== null) {
      const text = (data as { readonly text?: unknown }).text;
      if (typeof text === "string") return { kind: "text", text };
      const candidate =
        (data as { readonly url?: unknown; readonly previewUrl?: unknown }).url ??
        (data as { readonly previewUrl?: unknown }).previewUrl;
      if (typeof candidate === "string") return { kind: "url", url: candidate };
    }
    throw new ApiError(message("invalidPreviewUrl"), 502, true);
  }
}

function isThreadContextAttachment(value: unknown): value is ThreadContextAttachment {
  const item = record(value);
  return (
    item !== undefined &&
    typeof item.resourceId === "string" &&
    typeof item.versionId === "string" &&
    typeof item.name === "string" &&
    typeof item.mediaType === "string" &&
    Number.isSafeInteger(item.sizeBytes) &&
    (item.sizeBytes as number) >= 0
  );
}

function isThreadContextMessage(value: unknown): value is ThreadContextMessage {
  const item = record(value);
  return (
    item !== undefined &&
    typeof item.sequence === "number" &&
    Number.isSafeInteger(item.sequence) &&
    item.sequence > 0 &&
    (item.role === "user" || item.role === "assistant" || item.role === "runtime") &&
    typeof item.text === "string" &&
    (item.attachments === undefined ||
      (Array.isArray(item.attachments) && item.attachments.every(isThreadContextAttachment))) &&
    (item.phase === undefined || item.phase === "commentary" || item.phase === "final_answer") &&
    typeof item.createdAt === "string"
  );
}

function isThreadContinuityStatus(value: unknown): value is ThreadContinuityStatus {
  const item = record(value);
  return (
    item !== undefined &&
    Number.isSafeInteger(item.queueDepth) &&
    (item.queueDepth as number) >= 0 &&
    Number.isSafeInteger(item.contextSequence) &&
    (item.contextSequence as number) >= 0 &&
    Number.isSafeInteger(item.compactionWindow) &&
    (item.compactionWindow as number) >= 0 &&
    (item.sandboxState === undefined ||
      new Set(["running", "pausing", "paused", "resuming", "terminated", "unknown"]).has(
        item.sandboxState as string,
      ))
  );
}

export function canPreviewArtifact(mediaType: string | undefined): boolean {
  if (mediaType === undefined) return false;
  const [rawBase, ...rawParameters] = mediaType.split(";");
  const base = rawBase?.trim().toLowerCase();
  if (base === "text/plain") {
    return /^text\/plain\s*;\s*charset\s*=\s*utf-8\s*$/iu.test(mediaType);
  }
  return (
    rawParameters.length === 0 &&
    new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]).has(
      base ?? "",
    )
  );
}
