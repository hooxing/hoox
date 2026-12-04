import type {
  AdminUserAppFeatureSettings,
  IdentityAdminConfigurationDto,
  SaveUserAppFeatureSettingsRequest,
  TeamPolicy,
  UpdateIdentityAdminConfigurationRequest,
  UserAppFeatures,
} from "@hoox/protocol";
import { AdminApiError } from "./api.js";

/**
 * 自带用户端、功能开关与自定义 OIDC / OAuth 2.0 前端适配层。
 *
 * 将控制面路径、请求/响应字段归一化、错误码与优雅降级集中在单处。
 */
export const USER_APP_SETTINGS_PATH = "/user-app";
export const USER_APP_FEATURES_PATH = "/user-app/features";
export const USER_APP_TEAM_CREATORS_PATH = "/user-app/features/team-creators";
export const USER_APP_BOUND_ERROR_CODE = "AGENT_BOUND_TO_USER_APP";
export const USER_APP_FEATURE_CONFLICT_ERROR_CODE = "USER_APP_FEATURE_SETTINGS_CONFLICT";
export const USER_APP_FALLBACK_AGENT_ID = "agent_default";
export const CUSTOM_OIDC_CALLBACK_PATH = "/api/auth/callback/custom";

export interface TeamCreatorCandidateDto {
  readonly userId: string;
  readonly displayName: string | null;
  readonly email: string | null;
}

export type UserAppFeatureSettingsDto = AdminUserAppFeatureSettings & {
  /** 控制面尚未启用 /v1/admin/control/user-app/features 时标记为只读降级态。 */
  readonly degraded?: boolean;
};

export type { SaveUserAppFeatureSettingsRequest, TeamPolicy, UserAppFeatures };

export interface UserAppBoundAgentSummary {
  readonly id: string;
  readonly displayName: string;
  readonly status?: string;
  readonly currentRevision?: number;
  readonly description?: string;
  readonly welcomeMessage?: string;
  readonly suggestedQuestions?: readonly string[];
}

export interface UserAppSettingsDto {
  readonly enabled: boolean;
  readonly boundAgentDefinitionId: string;
  readonly generation: number;
  readonly agent?: UserAppBoundAgentSummary;
  readonly updatedAt?: string;
  readonly updatedBy?: string;
  /** 控制面尚未启用 /v1/admin/control/user-app 时用于提示只读降级态。 */
  readonly degraded?: boolean;
}

export interface UpdateUserAppSettingsInput {
  readonly expectedGeneration: number;
  readonly requestId?: string;
  readonly enabled: boolean;
  readonly boundAgentDefinitionId: string;
}

export type CustomOidcProtocol = "oidc" | "oauth2";
export type CustomOidcTokenEndpointAuth = "client_secret_basic" | "client_secret_post";

export interface CustomOidcConfigurationDto {
  readonly enabled: boolean;
  readonly displayName: string;
  readonly protocol: CustomOidcProtocol;
  readonly issuerUrl?: string;
  readonly authorizationUrl?: string;
  readonly tokenUrl?: string;
  readonly userInfoUrl?: string;
  readonly tokenEndpointAuth?: CustomOidcTokenEndpointAuth;
  readonly clientId: string;
  readonly secretConfigured: boolean;
  readonly scopes: readonly string[];
  readonly disableBuiltinLogin: boolean;
}

export interface CustomOidcUpdateInput {
  readonly enabled: boolean;
  readonly displayName: string;
  readonly protocol: CustomOidcProtocol;
  readonly issuerUrl?: string;
  readonly authorizationUrl?: string;
  readonly tokenUrl?: string;
  readonly userInfoUrl?: string;
  readonly tokenEndpointAuth?: CustomOidcTokenEndpointAuth;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly scopes: readonly string[];
  readonly disableBuiltinLogin: boolean;
}

export type UpdateIdentityWithCustomOidcRequest = UpdateIdentityAdminConfigurationRequest & {
  readonly customOidc?: CustomOidcUpdateInput;
};

export interface UserAppSettingsApiContract {
  readonly getUserAppSettings?: () => Promise<UserAppSettingsDto>;
  readonly updateUserAppSettings?: (
    input: UpdateUserAppSettingsInput,
  ) => Promise<UserAppSettingsDto>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export function normalizeUserAppBoundAgent(raw: unknown): UserAppBoundAgentSummary | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const id = readString(record.id);
  if (id === undefined) return undefined;
  const displayName = readString(record.displayName) ?? id;
  const status = readString(record.status);
  const currentRevision =
    typeof record.currentRevision === "number" && Number.isFinite(record.currentRevision)
      ? record.currentRevision
      : typeof record.revision === "number" && Number.isFinite(record.revision)
        ? record.revision
        : undefined;
  const description = readString(record.description);
  const welcomeMessage = readString(record.welcomeMessage);
  const suggestedQuestions = readStringArray(record.suggestedQuestions);
  return {
    id,
    displayName,
    ...(status === undefined ? {} : { status }),
    ...(currentRevision === undefined ? {} : { currentRevision }),
    ...(description === undefined ? {} : { description }),
    ...(welcomeMessage === undefined ? {} : { welcomeMessage }),
    ...(suggestedQuestions === undefined ? {} : { suggestedQuestions }),
  };
}

export function normalizeUserAppSettings(raw: unknown): UserAppSettingsDto {
  const record = asRecord(raw);
  if (record === undefined) {
    return {
      enabled: true,
      boundAgentDefinitionId: USER_APP_FALLBACK_AGENT_ID,
      generation: 0,
      degraded: true,
    };
  }
  const agent = normalizeUserAppBoundAgent(record.agent);
  const boundAgentDefinitionId =
    readString(record.boundAgentDefinitionId) ??
    readString(record.agentDefinitionId) ??
    agent?.id ??
    USER_APP_FALLBACK_AGENT_ID;
  const enabled = typeof record.enabled === "boolean" ? record.enabled : true;
  const generation =
    typeof record.generation === "number" &&
    Number.isSafeInteger(record.generation) &&
    record.generation >= 0
      ? record.generation
      : 0;
  const updatedAt = readString(record.updatedAt);
  const updatedBy = readString(record.updatedBy);
  return {
    enabled,
    boundAgentDefinitionId,
    generation,
    ...(agent === undefined ? {} : { agent }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(updatedBy === undefined ? {} : { updatedBy }),
  };
}

export function serializeUserAppUpdatePayload(
  input: UpdateUserAppSettingsInput,
): Record<string, unknown> {
  return {
    expectedGeneration: input.expectedGeneration,
    requestId: input.requestId ?? crypto.randomUUID(),
    enabled: input.enabled,
    agentDefinitionId: input.boundAgentDefinitionId,
  };
}

export function createDegradedUserAppSettings(): UserAppSettingsDto {
  return {
    enabled: true,
    boundAgentDefinitionId: USER_APP_FALLBACK_AGENT_ID,
    generation: 0,
    degraded: true,
  };
}

export function isBoundToUserAppConflict(error: unknown): boolean {
  return (
    error instanceof AdminApiError &&
    error.status === 409 &&
    error.code === USER_APP_BOUND_ERROR_CODE
  );
}

export function formatBoundAgentConflictMessage(): string {
  return "该 Agent 正被自带用户端使用，请先在「用户端设置」更换绑定或关闭用户端。";
}

export const DEFAULT_CUSTOM_OIDC_SCOPES: readonly string[] = ["openid", "profile", "email"];

export function parseCustomOidcScopes(value: string): readonly string[] {
  const parsed = [
    ...new Set(
      value
        .split(/[\s,]+/u)
        .map((token) => token.trim())
        .filter((token) => token.length > 0),
    ),
  ];
  return parsed.length > 0 ? parsed : DEFAULT_CUSTOM_OIDC_SCOPES;
}

export function isValidCustomOidcScope(scope: string): boolean {
  return /^[!#-[\]-~]{1,128}$/u.test(scope);
}

export function readCustomOidcConfiguration(
  identity: IdentityAdminConfigurationDto | undefined,
): CustomOidcConfigurationDto | undefined {
  if (identity === undefined) return undefined;
  const raw = asRecord((identity as unknown as Record<string, unknown>).customOidc);
  if (raw === undefined) return undefined;
  const protocol: CustomOidcProtocol = raw.protocol === "oauth2" ? "oauth2" : "oidc";
  const issuerUrl = readString(raw.issuerUrl);
  const authorizationUrl = readString(raw.authorizationUrl);
  const tokenUrl = readString(raw.tokenUrl);
  const userInfoUrl = readString(raw.userInfoUrl);
  const tokenEndpointAuth: CustomOidcTokenEndpointAuth | undefined =
    raw.tokenEndpointAuth === "client_secret_basic" ||
    raw.tokenEndpointAuth === "client_secret_post"
      ? raw.tokenEndpointAuth
      : undefined;
  const rawScopesArray = readStringArray(raw.scopes);
  const rawScopesString = readString(raw.scopes);
  const scopes =
    rawScopesArray !== undefined && rawScopesArray.length > 0
      ? rawScopesArray
      : rawScopesString !== undefined
        ? parseCustomOidcScopes(rawScopesString)
        : DEFAULT_CUSTOM_OIDC_SCOPES;
  return {
    enabled: raw.enabled === true,
    displayName: readString(raw.displayName) ?? "企业统一登录",
    protocol,
    ...(issuerUrl === undefined ? {} : { issuerUrl }),
    ...(authorizationUrl === undefined ? {} : { authorizationUrl }),
    ...(tokenUrl === undefined ? {} : { tokenUrl }),
    ...(userInfoUrl === undefined ? {} : { userInfoUrl }),
    ...(tokenEndpointAuth === undefined ? {} : { tokenEndpointAuth }),
    clientId: readString(raw.clientId) ?? "",
    secretConfigured: raw.secretConfigured === true,
    scopes,
    disableBuiltinLogin: raw.disableBuiltinLogin === true,
  };
}

export function buildIdentityUpdateWithCustomOidc(
  identity: IdentityAdminConfigurationDto,
  customOidc: CustomOidcUpdateInput,
): UpdateIdentityWithCustomOidcRequest {
  return {
    expectedVersionToken: identity.versionToken,
    emailPasswordEnabled: identity.emailPasswordEnabled,
    emailVerificationEnabled: identity.emailVerificationEnabled,
    ...(identity.emailFromAddress ? { emailFromAddress: identity.emailFromAddress } : {}),
    ...(identity.emailFromName ? { emailFromName: identity.emailFromName } : {}),
    ...(identity.smtpHost ? { smtpHost: identity.smtpHost } : {}),
    smtpPort: identity.smtpPort,
    smtpSecure: identity.smtpSecure,
    ...(identity.smtpUsername ? { smtpUsername: identity.smtpUsername } : {}),
    registrationEnabled: identity.registrationEnabled,
    phoneEnabled: identity.phoneEnabled,
    ...(identity.smsWebhookUrl ? { smsWebhookUrl: identity.smsWebhookUrl } : {}),
    providers: identity.providers.map(({ key, enabled, clientId }) => ({
      key,
      enabled,
      clientId,
    })),
    customOidc: { ...customOidc, scopes: [...customOidc.scopes] },
  };
}

export function defaultCustomOidcRedirectUri(): string {
  if (typeof window === "undefined" || !window.location?.origin) {
    return CUSTOM_OIDC_CALLBACK_PATH;
  }
  return `${window.location.origin}${CUSTOM_OIDC_CALLBACK_PATH}`;
}

export function isValidHttpsEndpoint(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidOidcIssuerUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!isValidHttpsEndpoint(trimmed)) return false;
  try {
    return new URL(trimmed).search.length === 0;
  } catch {
    return false;
  }
}

export function publicUserAppUrl(): string {
  if (typeof window === "undefined" || !window.location?.origin) return "/app";
  return `${window.location.origin}/app`;
}

export const DEFAULT_ADMIN_USER_APP_FEATURES: UserAppFeatures = Object.freeze({
  teams: true,
  personalization: true,
  cloudDrive: true,
  scheduledTasks: true,
  skillCenter: true,
});

export const DEFAULT_TEAM_POLICY: TeamPolicy = Object.freeze({
  creationMode: "all",
  creatorUserIds: [],
  maxTeamsPerCreator: 3,
  maxMembersPerTeam: null,
});

export function createDegradedUserAppFeatureSettings(): UserAppFeatureSettingsDto {
  return {
    generation: 0,
    features: { ...DEFAULT_ADMIN_USER_APP_FEATURES },
    team: { ...DEFAULT_TEAM_POLICY, creatorUserIds: [] },
    mail: { configured: false, configurationPath: "/user-app?tab=auth" },
    degraded: true,
  };
}

export function normalizeUserAppFeatureSettings(raw: unknown): UserAppFeatureSettingsDto {
  const record = asRecord(raw);
  if (record === undefined) return createDegradedUserAppFeatureSettings();
  const rawFeatures = asRecord(record.features);
  const rawTeam = asRecord(record.team);
  const rawMail = asRecord(record.mail);
  if (rawFeatures === undefined || rawTeam === undefined || rawMail === undefined) {
    return createDegradedUserAppFeatureSettings();
  }
  if (
    typeof record.generation !== "number" ||
    !Number.isSafeInteger(record.generation) ||
    record.generation < 0
  ) {
    return createDegradedUserAppFeatureSettings();
  }
  if (
    typeof rawFeatures.teams !== "boolean" ||
    typeof rawFeatures.personalization !== "boolean" ||
    typeof rawFeatures.cloudDrive !== "boolean" ||
    typeof rawFeatures.scheduledTasks !== "boolean" ||
    typeof rawFeatures.skillCenter !== "boolean"
  ) {
    return createDegradedUserAppFeatureSettings();
  }
  if (rawTeam.creationMode !== "all" && rawTeam.creationMode !== "allowlist") {
    return createDegradedUserAppFeatureSettings();
  }
  if (
    typeof rawTeam.maxTeamsPerCreator !== "number" ||
    !Number.isSafeInteger(rawTeam.maxTeamsPerCreator) ||
    rawTeam.maxTeamsPerCreator < 0 ||
    rawTeam.maxTeamsPerCreator > 100
  ) {
    return createDegradedUserAppFeatureSettings();
  }
  const validMaxMembers =
    rawTeam.maxMembersPerTeam === null ||
    (typeof rawTeam.maxMembersPerTeam === "number" &&
      Number.isSafeInteger(rawTeam.maxMembersPerTeam) &&
      rawTeam.maxMembersPerTeam >= 1 &&
      rawTeam.maxMembersPerTeam <= 10000);
  if (!validMaxMembers) {
    return createDegradedUserAppFeatureSettings();
  }
  if (
    !Array.isArray(rawTeam.creatorUserIds) ||
    rawTeam.creatorUserIds.some((id) => typeof id !== "string" || id.trim().length === 0)
  ) {
    return createDegradedUserAppFeatureSettings();
  }
  if (typeof rawMail.configured !== "boolean") {
    return createDegradedUserAppFeatureSettings();
  }
  const creatorUserIds = [
    ...new Set((rawTeam.creatorUserIds as readonly string[]).map((id) => id.trim())),
  ];
  return {
    generation: record.generation,
    features: {
      teams: rawFeatures.teams,
      personalization: rawFeatures.personalization,
      cloudDrive: rawFeatures.cloudDrive,
      scheduledTasks: rawFeatures.scheduledTasks,
      skillCenter: rawFeatures.skillCenter,
    },
    team: {
      creationMode: rawTeam.creationMode,
      creatorUserIds,
      maxTeamsPerCreator: rawTeam.maxTeamsPerCreator,
      maxMembersPerTeam: rawTeam.maxMembersPerTeam as number | null,
    },
    mail: {
      configured: rawMail.configured,
      configurationPath: "/user-app?tab=auth",
    },
  };
}

export function normalizeTeamCreatorCandidates(raw: unknown): readonly TeamCreatorCandidateDto[] {
  const record = asRecord(raw);
  const items = Array.isArray(raw) ? raw : Array.isArray(record?.items) ? record.items : [];
  const results: TeamCreatorCandidateDto[] = [];
  for (const entry of items) {
    const item = asRecord(entry);
    if (item === undefined) continue;
    const userId = readString(item.userId);
    if (userId === undefined) continue;
    const displayName = readString(item.displayName) ?? null;
    const email = readString(item.email) ?? null;
    results.push({ userId, displayName, email });
  }
  return results;
}

export function isFeatureSettingsConflict(error: unknown): boolean {
  return (
    error instanceof AdminApiError &&
    error.status === 409 &&
    error.code === USER_APP_FEATURE_CONFLICT_ERROR_CODE
  );
}
