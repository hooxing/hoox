import { legacy } from "./i18n/message.js";
import type {
  AdminCreateHttpDraft,
  AdminHttpDraftDto,
  AdminHttpOverview,
  AdminHttpTrial,
  AdminHttpTrialResult,
  AdminCreateMcpDraft,
  AdminUpdateMcpDraft,
  AdminSetMcpDraftCredential,
  AdminExternalToolOverview,
  AdminExternalToolBatchDto,
  AdminExternalToolGeneration,
  AdminRevokeExternalToolBatch,
  AdminMcpDraftDto,
  AdminMcpProbeReport,
  CliDelegatedScope,
  AdminHttpToolPreviewRequest,
  AdminHttpToolPreview,
  AdminAgentDefinitionList,
  AdminAgentGeneration,
  AdminAgentRevisionHistory,
  AdminCreateAgentDefinition,
  AdminRestoreAgentDefinition,
  AdminRestoreAgentDefinitionResponse,
  AdminRevokeAgentRevision,
  AdminSaveAgentRevision,
  AgentDefinitionDto,
  AgentCliOwnership,
  AgentRevisionDto,
  CliAgentPublishRequest,
  AdminControlOverviewDto,
  AgentMetricsQueryDto,
  AgentMetricsRowDto,
  ControlAuditEventDto,
  CreateRuntimeSettingsDraftRequest,
  DiscoverModelProviderModelsRequest,
  DiscoverModelProviderModelsResponseDto,
  IdentityAdminConfigurationDto,
  MemoryProviderRevisionDto,
  ModelProviderControlRevisionRequest,
  ModelProviderRevisionDto,
  PiModelCatalogModelDto,
  PiModelCatalogProviderDto,
  PlatformUserPageDto,
  PlatformUserSummaryDto,
  ProbeControlRevisionRequest,
  PublishControlRevisionRequest,
  PublishSandboxRoutingRequest,
  RuntimeSettingsRevisionDto,
  RuntimeConfigPreview,
  RuntimeConfigImport,
  ModelUsage24hDto,
  SandboxControlDto,
  SandboxProfileRevisionDto,
  SaveMemoryProviderConfigurationRequest,
  SaveModelProviderConfigurationRequest,
  SaveRuntimeSettingsConfigurationRequest,
  SaveSandboxProfileRequest,
  SaveWebToolsConfiguration,
  TestWebProvider,
  UpdateIdentityAdminConfigurationRequest,
  UpdatePlatformUserStatusRequest,
  WebToolsConfiguration,
} from "@hoox/protocol";
import { adminAuthorizationHeader } from "./admin-session.js";
import { AdminApiError, throwIfWriteDiscarded } from "./api.js";
import type { AdminBranding, SaveBrandingRequest } from "@hoox/protocol";
import {
  findLocalPiModelCatalogModels,
  listLocalPiModelCatalogProviders,
} from "./pi-model-catalog.js";
import {
  createDegradedUserAppFeatureSettings,
  createDegradedUserAppSettings,
  formatBoundAgentConflictMessage,
  normalizeTeamCreatorCandidates,
  normalizeUserAppFeatureSettings,
  normalizeUserAppSettings,
  serializeUserAppUpdatePayload,
  type SaveUserAppFeatureSettingsRequest,
  type TeamCreatorCandidateDto,
  USER_APP_BOUND_ERROR_CODE,
  USER_APP_FEATURES_PATH,
  USER_APP_SETTINGS_PATH,
  USER_APP_TEAM_CREATORS_PATH,
  type UpdateIdentityWithCustomOidcRequest,
  type UpdateUserAppSettingsInput,
  type UserAppFeatureSettingsDto,
  type UserAppSettingsDto,
} from "./user-app-api.js";

export type AdminCreateAgentDefinitionInput = AdminCreateAgentDefinition;

interface SuccessEnvelope<T> {
  readonly data: T;
}

interface ListEnvelope<T> {
  readonly items: readonly T[];
}

interface ErrorEnvelope {
  readonly validationErrors?: AdminApiError["fields"];
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly retryable?: boolean;
  };
}

const GENERIC_CONFLICT_MESSAGE = legacy("resourceStatusChanged");
const GENERIC_DEPENDENCY_MESSAGE = legacy("dependencyTemporarilyUnavailable");
const PROBE_PATH_PATTERN =
  /^(?:\/(?:model|memory)-providers\/[^/]+\/revisions\/\d+\/probe|\/model-providers\/discover)$/u;
const CONTROL_CONFIG_PATH_PATTERN =
  /^\/(?:model-providers|memory-providers|runtime-settings)(?:\/|$)/u;

function messageFor(status: number): string {
  if (status === 400) return legacy("configInvalidCheckFields");
  if (status === 401 || status === 403) return legacy("noControlPlaneAccess");
  if (status === 404) return legacy("configNotFoundRefresh");
  if (status === 409) return legacy("configUpdatedRefresh");
  if (status === 503) return legacy("connectionTestOrDependencyError");
  return legacy("adminServiceUnavailableRetry");
}

function resolveControlErrorMessage(
  path: string,
  status: number,
  code: string | undefined,
  serverMessage: string | undefined,
): string {
  if (status === 409 && code === USER_APP_BOUND_ERROR_CODE) {
    return formatBoundAgentConflictMessage();
  }
  const normalized = serverMessage?.trim();
  if (status === 400 && normalized !== undefined && normalized !== "") {
    return normalized;
  }
  if (
    status === 503 &&
    code === "DEPENDENCY_UNAVAILABLE" &&
    PROBE_PATH_PATTERN.test(path) &&
    normalized !== undefined &&
    normalized !== "" &&
    normalized !== GENERIC_DEPENDENCY_MESSAGE
  ) {
    return normalized;
  }
  if (
    status === 409 &&
    code === "CONFLICT" &&
    CONTROL_CONFIG_PATH_PATTERN.test(path) &&
    normalized !== undefined &&
    normalized !== "" &&
    normalized !== GENERIC_CONFLICT_MESSAGE
  ) {
    return normalized;
  }
  return messageFor(status);
}

export interface AdminControlActor {
  readonly userId?: string;
  readonly displayName?: string;
  readonly email?: string;
}

export interface AdminControlAccess {
  readonly allowed: boolean;
  readonly canTransferRuntimeConfig?: boolean;
  readonly canManageHttpTools?: boolean;
  readonly demoReleaseId?: string;
  readonly actor?: AdminControlActor;
}

export type WebToolsTestErrorCode =
  | "KEY_MISSING"
  | "UPSTREAM_HTTP"
  | "UPSTREAM_NETWORK"
  | "UPSTREAM_TIMEOUT"
  | "INVALID_RESPONSE";

export type WebToolsTestResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: WebToolsTestErrorCode;
      readonly upstreamStatus?: number;
      readonly message: string;
    };

export function resolveAdminActorDisplayName(
  actor?: AdminControlActor,
  fallback = legacy("administrator"),
): string {
  const displayName = actor?.displayName?.trim();
  if (displayName) return displayName;
  const email = actor?.email?.trim();
  if (email) return email;
  return fallback;
}

export class AdminControlApi {
  listAccessTokens(input: {
    readonly status: AdminAccessTokenStatus;
    readonly cursor?: string;
  }): Promise<AdminAccessTokenPageDto> {
    const query = new URLSearchParams({ status: input.status });
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    return this.request(`/access-tokens?${query.toString()}`);
  }
  createAccessToken(input: {
    readonly name: string;
    readonly scopes: readonly ("agent-config:read" | "agent-config:write")[];
    readonly expiresAt?: string;
    readonly workflow?: true;
  }): Promise<{ readonly token: string; readonly accessToken: AdminAccessTokenDto }> {
    return this.request("/access-tokens", { method: "POST", body: JSON.stringify(input) });
  }
  revokeAccessToken(id: string): Promise<{ readonly revoked: boolean }> {
    return this.request(`/access-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  inspectCliLogin(code: string): Promise<{
    readonly name: string;
    readonly expiresAt: string;
    readonly workspaceId?: string;
    readonly delegatedScopes?: readonly CliDelegatedScope[];
  }> {
    return this.request("/cli-login/inspect", { method: "POST", body: JSON.stringify({ code }) });
  }
  approveCliLogin(
    code: string,
    writeAccess: boolean,
    workspaceId?: string,
    delegatedScopes?: readonly CliDelegatedScope[],
  ): Promise<{ readonly authorized: true }> {
    return this.request("/cli-login/approve", {
      method: "POST",
      body: JSON.stringify({
        code,
        writeAccess,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(delegatedScopes?.length ? { delegatedScopes } : {}),
      }),
    });
  }
  getBranding(): Promise<AdminBranding> {
    return this.request("/branding");
  }
  saveBranding(input: SaveBrandingRequest): Promise<AdminBranding> {
    return this.request("/branding", { method: "PUT", body: JSON.stringify(input) });
  }
  exportRuntimeConfig(): Promise<{ file: string }> {
    return this.request("/runtime-config/export", { cache: "no-store" });
  }
  previewRuntimeConfig(file: string): Promise<RuntimeConfigPreview> {
    return this.request("/runtime-config/preview", {
      method: "POST",
      body: JSON.stringify({ file }),
    });
  }
  importRuntimeConfig(input: RuntimeConfigImport): Promise<RuntimeConfigPreview> {
    return this.request("/runtime-config/import", { method: "POST", body: JSON.stringify(input) });
  }
  getWebToolsConfiguration(): Promise<WebToolsConfiguration> {
    return this.request("/web-tools", { cache: "no-store" });
  }
  saveWebToolsConfiguration(input: SaveWebToolsConfiguration): Promise<WebToolsConfiguration> {
    return this.request("/web-tools", { method: "PUT", body: JSON.stringify(input) });
  }
  testWebToolsProvider(input: TestWebProvider): Promise<WebToolsTestResult> {
    return this.request("/web-tools/test", { method: "POST", body: JSON.stringify(input) });
  }
  sandboxOverview(): Promise<SandboxControlDto> {
    return this.request("/sandbox");
  }
  saveSandboxProfile(input: SaveSandboxProfileRequest): Promise<SandboxProfileRevisionDto> {
    return this.request("/sandbox/profiles", { method: "PUT", body: JSON.stringify(input) });
  }
  publishSandboxRouting(input: PublishSandboxRoutingRequest): Promise<SandboxControlDto> {
    return this.request("/sandbox/routing", { method: "PUT", body: JSON.stringify(input) });
  }
  probeSandboxProfile(
    providerKey: string,
    revision: number,
  ): Promise<{
    healthy: boolean;
    durationMs: number;
    browserProbe?: SandboxProfileRevisionDto["browserProbe"];
    failureCode?: "ALIYUN_CONFLICTING_E2B_ENV";
  }> {
    return this.request(`/sandbox/profiles/${encodeURIComponent(providerKey)}/${revision}/probe`, {
      method: "POST",
    });
  }
  private readonly pendingIdempotencyKeys = new Map<string, string>();

  constructor(
    private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
    private readonly baseUrl = "/v1/admin/control",
    private readonly idempotencyKey: () => string = () => crypto.randomUUID(),
    private readonly authorizationHeader: () => string | undefined = adminAuthorizationHeader,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}, trialKey?: string): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    const authorizationHeader = this.authorizationHeader();
    if (authorizationHeader !== undefined) headers.set("Authorization", authorizationHeader);
    let requestFingerprint: string | undefined;
    if (trialKey !== undefined) {
      headers.set("Content-Type", "application/json");
      headers.set("Idempotency-Key", trialKey);
    } else if (init.body !== undefined) {
      headers.set("Content-Type", "application/json");
      requestFingerprint = await fingerprintWriteRequest(init.method ?? "GET", path, init.body);
      let key = this.pendingIdempotencyKeys.get(requestFingerprint);
      if (key === undefined) {
        key = this.idempotencyKey();
        if (this.pendingIdempotencyKeys.size >= 32) {
          const oldest = this.pendingIdempotencyKeys.keys().next().value;
          if (oldest !== undefined) this.pendingIdempotencyKeys.delete(oldest);
        }
        this.pendingIdempotencyKeys.set(requestFingerprint, key);
      }
      // 提交结果未知时必须以原命令重试；仅缓存请求摘要，避免保留密钥等正文。
      headers.set("Idempotency-Key", key);
    }
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        ...init,
        credentials: "same-origin",
        headers,
      });
    } catch {
      throw new AdminApiError(legacy("adminServiceUnreachable"), 0, true);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const failure = body as ErrorEnvelope | undefined;
      const code = failure?.error?.code;
      const retryable = failure?.error?.retryable ?? response.status >= 500;
      if (requestFingerprint !== undefined && !retryable) {
        this.pendingIdempotencyKeys.delete(requestFingerprint);
      }
      throw new AdminApiError(
        resolveControlErrorMessage(path, response.status, code, failure?.error?.message),
        response.status,
        retryable,
        code,
        Array.isArray(failure?.validationErrors) ? failure.validationErrors : undefined,
      );
    }
    if (typeof body !== "object" || body === null || !("data" in body)) {
      throw new AdminApiError(legacy("adminServiceBadData"), 502, true);
    }
    if (requestFingerprint !== undefined) {
      this.pendingIdempotencyKeys.delete(requestFingerprint);
    }
    return (body as SuccessEnvelope<T>).data;
  }

  listHttpTools(): Promise<AdminHttpOverview> {
    return this.request("/external-tools/http", { cache: "no-store" });
  }
  saveHttpDraft(input: AdminCreateHttpDraft, create: boolean): Promise<AdminHttpDraftDto> {
    const { draftId, ...body } = input;
    return this.request(create ? "/external-tools/http-drafts" : httpDraftPath(draftId), {
      method: create ? "POST" : "PUT",
      body: JSON.stringify(create ? input : body),
    });
  }
  setHttpCredential(id: string, input: AdminSetMcpDraftCredential): Promise<AdminHttpDraftDto> {
    return this.request(`${httpDraftPath(id)}/credential`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }
  async tryHttpDraft(
    id: string,
    input: AdminHttpTrial,
    actorId?: string,
  ): Promise<AdminHttpTrialResult> {
    const path = `${httpDraftPath(id)}/test`;
    const init = { method: "POST", body: JSON.stringify(input) };
    if (!input.confirmWrite) return this.request(path, init);
    const slot = await fingerprintWriteRequest(
      "http-trial",
      path,
      JSON.stringify([actorId, input.expectedGeneration]),
    );
    const key = sessionStorage.getItem(slot) ?? this.idempotencyKey();
    sessionStorage.setItem(slot, key);
    const clear = () => {
      if (sessionStorage.getItem(slot) === key) sessionStorage.removeItem(slot);
    };
    try {
      const result = await this.request<AdminHttpTrialResult>(path, init, key);
      clear();
      return result;
    } catch (error) {
      if (error instanceof AdminApiError && (error.status === 400 || error.status === 409)) clear();
      throw error;
    }
  }
  publishHttpDraft(
    id: string,
    input: AdminExternalToolGeneration,
  ): Promise<AdminExternalToolBatchDto> {
    return this.request(`${httpDraftPath(id)}/publish`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  listExternalTools(): Promise<AdminExternalToolOverview> {
    return this.request("/external-tools", { cache: "no-store" });
  }

  createMcpDraft(input: AdminCreateMcpDraft): Promise<AdminMcpDraftDto> {
    return this.request("/external-tools/mcp-drafts", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  updateMcpDraft(id: string, input: AdminUpdateMcpDraft): Promise<AdminMcpDraftDto> {
    return this.request(mcpDraftPath(id), { method: "PUT", body: JSON.stringify(input) });
  }

  setMcpCredential(id: string, input: AdminSetMcpDraftCredential): Promise<AdminMcpDraftDto> {
    return this.request(`${mcpDraftPath(id)}/credential`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  probeMcpDraft(id: string, input: AdminExternalToolGeneration): Promise<AdminMcpProbeReport> {
    return this.request(`${mcpDraftPath(id)}/probe`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  publishMcpDraft(
    id: string,
    input: AdminExternalToolGeneration,
  ): Promise<AdminExternalToolBatchDto> {
    return this.request(`${mcpDraftPath(id)}/publish`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  revokeToolBatch(
    id: string,
    input: AdminRevokeExternalToolBatch,
  ): Promise<AdminExternalToolBatchDto> {
    return this.request(`/external-tools/batches/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  previewHttpTool(input: AdminHttpToolPreviewRequest): Promise<AdminHttpToolPreview> {
    return this.request("/external-tools/http/preview", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  listAgentDefinitions(signal?: AbortSignal): Promise<AdminAgentDefinitionList> {
    return this.request("/agent-definitions", { cache: "no-store", ...(signal ? { signal } : {}) });
  }

  async exportAgentConfiguration(
    id: string,
    revisionId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const headers = new Headers({ Accept: "application/yaml" });
    const authorizationHeader = this.authorizationHeader();
    if (authorizationHeader !== undefined) headers.set("Authorization", authorizationHeader);
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${agentRevisionPath(id, revisionId)}/export`, {
        credentials: "same-origin",
        cache: "no-store",
        headers,
        ...(signal ? { signal } : {}),
      });
    } catch {
      throw new AdminApiError(legacy("adminServiceUnreachable"), 0, true);
    }
    if (!response.ok) {
      await throwIfWriteDiscarded(response);
      throw new AdminApiError(messageFor(response.status), response.status, response.status >= 500);
    }
    return response.text();
  }

  validateAgentConfiguration(
    yaml: string,
    definitionId?: string,
    expectedGeneration?: number,
  ): Promise<{
    valid: boolean;
    definitionId?: string;
    errors?: readonly { path: string; code: string; message: string }[];
  }> {
    return this.transferAgentConfiguration(yaml, true, definitionId, expectedGeneration);
  }

  importAgentConfiguration(
    yaml: string,
    definitionId?: string,
    expectedGeneration?: number,
  ): Promise<unknown> {
    return this.transferAgentConfiguration(yaml, false, definitionId, expectedGeneration);
  }

  private transferAgentConfiguration(
    yaml: string,
    dryRun: boolean,
    definitionId?: string,
    expectedGeneration?: number,
  ): Promise<{
    valid: boolean;
    definitionId?: string;
    errors?: readonly { path: string; code: string; message: string }[];
  }> {
    return this.request(
      definitionId === undefined
        ? "/agent-definitions/import"
        : `${agentPath(definitionId)}/import`,
      {
        method: "POST",
        body: JSON.stringify({
          yaml,
          dryRun,
          ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
        }),
      },
    );
  }

  listAgentRevisions(id: string, signal?: AbortSignal): Promise<AdminAgentRevisionHistory> {
    return this.request(`${agentPath(id)}/revisions`, {
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
  }

  readAgentRevision(id: string, revisionId: string): Promise<AgentRevisionDto> {
    return this.request(agentRevisionPath(id, revisionId), { cache: "no-store" });
  }

  readAgentCliOwnership(id: string): Promise<AgentCliOwnership> {
    return this.request(`${agentPath(id)}/cli-ownership`, { cache: "no-store" });
  }

  setAgentCliOwnership(
    id: string,
    assigned: boolean,
    expectedGeneration: number,
  ): Promise<AgentDefinitionDto> {
    return this.request(`${agentPath(id)}/cli-ownership`, {
      method: "PUT",
      body: JSON.stringify({ assigned, expectedGeneration }),
    });
  }

  readCliAgentPublication(id: string, requestId: string): Promise<CliAgentPublishRequest> {
    return this.request(`${agentPath(id)}/cli-publications/${encodeURIComponent(requestId)}`, {
      cache: "no-store",
    });
  }

  confirmCliAgentPublication(id: string, requestId: string): Promise<AgentDefinitionDto> {
    return this.request(`${agentPath(id)}/cli-publications/${encodeURIComponent(requestId)}`, {
      method: "POST",
      body: "{}",
    });
  }

  createAgentDefinition(
    input: AdminCreateAgentDefinitionInput,
  ): Promise<{ definition: AgentDefinitionDto; revision: AgentRevisionDto }> {
    return this.request("/agent-definitions", { method: "POST", body: JSON.stringify(input) });
  }

  saveAgentRevision(id: string, input: AdminSaveAgentRevision): Promise<AgentRevisionDto> {
    return this.request(`${agentPath(id)}/revisions`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  restoreAgentDefinition(
    id: string,
    input: AdminRestoreAgentDefinition,
  ): Promise<AdminRestoreAgentDefinitionResponse> {
    return this.request(`${agentPath(id)}/restore`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  deactivateAgentDefinition(id: string, input: AdminAgentGeneration): Promise<AgentDefinitionDto> {
    return this.request(`${agentPath(id)}/deactivate`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  revokeAgentRevision(
    id: string,
    revisionId: string,
    input: AdminRevokeAgentRevision,
  ): Promise<AgentDefinitionDto> {
    return this.request(`${agentRevisionPath(id, revisionId)}/revoke`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async getUserAppSettings(): Promise<UserAppSettingsDto> {
    try {
      const raw = await this.request<unknown>(USER_APP_SETTINGS_PATH, { cache: "no-store" });
      return normalizeUserAppSettings(raw);
    } catch (reason) {
      if (reason instanceof AdminApiError && reason.status === 404) {
        return createDegradedUserAppSettings();
      }
      throw reason;
    }
  }

  async updateUserAppSettings(input: UpdateUserAppSettingsInput): Promise<UserAppSettingsDto> {
    const raw = await this.request<unknown>(USER_APP_SETTINGS_PATH, {
      method: "PUT",
      body: JSON.stringify(serializeUserAppUpdatePayload(input)),
    });
    return normalizeUserAppSettings(raw);
  }

  async getUserAppFeatureSettings(): Promise<UserAppFeatureSettingsDto> {
    try {
      const raw = await this.request<unknown>(USER_APP_FEATURES_PATH, { cache: "no-store" });
      return normalizeUserAppFeatureSettings(raw);
    } catch (reason) {
      if (reason instanceof AdminApiError && reason.status === 404) {
        return createDegradedUserAppFeatureSettings();
      }
      throw reason;
    }
  }

  async updateUserAppFeatureSettings(
    input: SaveUserAppFeatureSettingsRequest,
  ): Promise<UserAppFeatureSettingsDto> {
    const raw = await this.request<unknown>(USER_APP_FEATURES_PATH, {
      method: "PUT",
      body: JSON.stringify(input),
    });
    return normalizeUserAppFeatureSettings(raw);
  }

  async listTeamCreatorCandidates(
    input: { readonly query?: string; readonly limit?: number } = {},
  ): Promise<readonly TeamCreatorCandidateDto[]> {
    const params = new URLSearchParams();
    if (input.query !== undefined && input.query.trim().length > 0) {
      params.set("query", input.query.trim());
    }
    if (input.limit !== undefined) {
      params.set("limit", String(input.limit));
    }
    const suffix = params.size === 0 ? "" : `?${params.toString()}`;
    const raw = await this.request<unknown>(`${USER_APP_TEAM_CREATORS_PATH}${suffix}`, {
      cache: "no-store",
    });
    return normalizeTeamCreatorCandidates(raw);
  }

  overview(): Promise<AdminControlOverviewDto> {
    return this.request("/overview");
  }

  getControlAccess(): Promise<AdminControlAccess> {
    return this.request("/access");
  }

  getAgentAccess(signal?: AbortSignal): Promise<{
    readonly canRead: boolean;
    readonly canWrite: boolean;
    readonly canPublish: boolean;
  }> {
    return this.request("/agent-access", { cache: "no-store", ...(signal ? { signal } : {}) });
  }

  modelUsage(modelId?: string): Promise<ModelUsage24hDto> {
    const params = new URLSearchParams();
    if (modelId !== undefined) params.set("modelId", modelId);
    return this.request(`/model-usage${params.size === 0 ? "" : `?${params.toString()}`}`, {
      cache: "no-store",
    });
  }

  async agentMetrics(query: AgentMetricsQueryDto) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, value);
    const response = await this.request<{ readonly items: readonly AgentMetricsRowDto[] }>(
      `/agent-metrics?${params.toString()}`,
    );
    return response.items;
  }

  getIdentityConfiguration(): Promise<IdentityAdminConfigurationDto> {
    return this.request("/identity");
  }

  updateIdentityConfiguration(
    input: UpdateIdentityAdminConfigurationRequest | UpdateIdentityWithCustomOidcRequest,
  ): Promise<IdentityAdminConfigurationDto> {
    return this.request("/identity", { method: "PUT", body: JSON.stringify(input) });
  }

  async listModelProviders(): Promise<readonly ModelProviderRevisionDto[]> {
    return (await this.request<ListEnvelope<ModelProviderRevisionDto>>("/model-providers")).items;
  }

  async listPiModelCatalogProviders(): Promise<readonly PiModelCatalogProviderDto[]> {
    try {
      return (
        await this.request<ListEnvelope<PiModelCatalogProviderDto>>("/model-catalog/providers")
      ).items;
    } catch (reason) {
      if (catalogServiceUnavailable(reason)) return listLocalPiModelCatalogProviders();
      throw reason;
    }
  }

  async findPiModelCatalogModels(input: {
    readonly providerId?: string;
    readonly query?: string;
    readonly limit?: number;
  }): Promise<readonly PiModelCatalogModelDto[]> {
    const query = new URLSearchParams();
    if (input.providerId !== undefined) query.set("providerId", input.providerId);
    if (input.query !== undefined) query.set("query", input.query);
    query.set("limit", String(input.limit ?? 50));
    try {
      return (
        await this.request<ListEnvelope<PiModelCatalogModelDto>>(
          `/model-catalog/models?${query.toString()}`,
        )
      ).items;
    } catch (reason) {
      if (catalogServiceUnavailable(reason)) {
        return findLocalPiModelCatalogModels({
          ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
          ...(input.query === undefined ? {} : { query: input.query }),
          limit: input.limit ?? 50,
        });
      }
      throw reason;
    }
  }

  async listMemoryProviders(): Promise<readonly MemoryProviderRevisionDto[]> {
    return (await this.request<ListEnvelope<MemoryProviderRevisionDto>>("/memory-providers")).items;
  }

  async listRuntimeSettings(): Promise<readonly RuntimeSettingsRevisionDto[]> {
    return (await this.request<ListEnvelope<RuntimeSettingsRevisionDto>>("/runtime-settings"))
      .items;
  }

  async listAudits(limit = 50): Promise<readonly ControlAuditEventDto[]> {
    return (await this.request<ListEnvelope<ControlAuditEventDto>>(`/audits?limit=${limit}`)).items;
  }

  listUsers(
    input: { readonly query?: string; readonly limit?: number } = {},
  ): Promise<PlatformUserPageDto> {
    const query = new URLSearchParams({ limit: String(input.limit ?? 100) });
    if (input.query !== undefined) query.set("query", input.query);
    return this.request(`/users?${query.toString()}`);
  }

  updateUserStatus(
    userId: string,
    input: UpdatePlatformUserStatusRequest,
  ): Promise<PlatformUserSummaryDto> {
    return this.request(`/users/${encodeURIComponent(userId)}/status`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  saveModelConfiguration(
    input: SaveModelProviderConfigurationRequest,
  ): Promise<ModelProviderRevisionDto> {
    return this.request("/model-providers/current", { method: "PUT", body: JSON.stringify(input) });
  }

  discoverModelProviderModels(
    input: DiscoverModelProviderModelsRequest,
  ): Promise<DiscoverModelProviderModelsResponseDto> {
    return this.request("/model-providers/discover", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  saveMemoryConfiguration(
    input: SaveMemoryProviderConfigurationRequest,
  ): Promise<MemoryProviderRevisionDto> {
    return this.request("/memory-providers/current", {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  createRuntimeSettingsDraft(
    input: CreateRuntimeSettingsDraftRequest,
  ): Promise<RuntimeSettingsRevisionDto> {
    return this.request("/runtime-settings", { method: "POST", body: JSON.stringify(input) });
  }

  saveRuntimeSettingsConfiguration(
    input: SaveRuntimeSettingsConfigurationRequest,
  ): Promise<RuntimeSettingsRevisionDto> {
    return this.request("/runtime-settings/current", {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  probe(
    kind: "model-providers" | "memory-providers",
    providerKey: string,
    revision: number,
    input: ProbeControlRevisionRequest | ModelProviderControlRevisionRequest,
  ): Promise<ModelProviderRevisionDto | MemoryProviderRevisionDto> {
    return this.request(`/${kind}/${encodeURIComponent(providerKey)}/revisions/${revision}/probe`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  publish(
    kind: "model-providers" | "memory-providers" | "runtime-settings",
    providerKey: string,
    revision: number,
    input: PublishControlRevisionRequest | ModelProviderControlRevisionRequest,
  ): Promise<ModelProviderRevisionDto | MemoryProviderRevisionDto | RuntimeSettingsRevisionDto> {
    return this.request(
      `/${kind}/${encodeURIComponent(providerKey)}/revisions/${revision}/publish`,
      { method: "POST", body: JSON.stringify(input) },
    );
  }
}

export interface AdminAccessTokenDto {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly ("agent-config:read" | "agent-config:write")[];
  readonly delegatedScopes?: readonly CliDelegatedScope[];
  readonly createdBy: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string;
  readonly autoRenew?: boolean;
  readonly revokedAt: string | null;
}

export type AdminAccessTokenStatus = "active" | "expired" | "revoked";

export interface AdminAccessTokenPageDto {
  readonly items: readonly AdminAccessTokenDto[];
  readonly nextCursor: string | null;
}

export type AdminAccessTokenApiContract = Pick<
  AdminControlApi,
  | "listAccessTokens"
  | "createAccessToken"
  | "revokeAccessToken"
  | "inspectCliLogin"
  | "approveCliLogin"
>;

async function fingerprintWriteRequest(
  method: string,
  path: string,
  body: BodyInit | null,
): Promise<string> {
  if (body !== null && typeof body !== "string") {
    throw new AdminApiError(legacy("apiInvalidRequestBody"), 400, false);
  }
  const bytes = new TextEncoder().encode(`${method}\n${path}\n${body ?? ""}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}

function catalogServiceUnavailable(reason: unknown): reason is AdminApiError {
  return (
    reason instanceof AdminApiError &&
    (reason.status === 0 || (reason.status >= 500 && reason.retryable))
  );
}

export type AdminControlApiContract = Pick<
  AdminControlApi,
  | "overview"
  | "getControlAccess"
  | "agentMetrics"
  | "modelUsage"
  | "getIdentityConfiguration"
  | "updateIdentityConfiguration"
  | "listModelProviders"
  | "listPiModelCatalogProviders"
  | "findPiModelCatalogModels"
  | "listMemoryProviders"
  | "listRuntimeSettings"
  | "listAudits"
  | "listUsers"
  | "updateUserStatus"
  | "saveModelConfiguration"
  | "saveMemoryConfiguration"
  | "createRuntimeSettingsDraft"
  | "saveRuntimeSettingsConfiguration"
  | "probe"
  | "publish"
> &
  Partial<
    Pick<
      AdminControlApi,
      | "discoverModelProviderModels"
      | "getUserAppSettings"
      | "updateUserAppSettings"
      | "getUserAppFeatureSettings"
      | "updateUserAppFeatureSettings"
      | "listTeamCreatorCandidates"
      | "getBranding"
      | "saveBranding"
      | "exportRuntimeConfig"
      | "previewRuntimeConfig"
      | "importRuntimeConfig"
      | "getWebToolsConfiguration"
      | "saveWebToolsConfiguration"
      | "testWebToolsProvider"
    >
  >;

export type WebToolsApiContract = Pick<
  AdminControlApi,
  "getWebToolsConfiguration" | "saveWebToolsConfiguration" | "testWebToolsProvider"
>;

function agentPath(id: string): string {
  return `/agent-definitions/${encodeURIComponent(id)}`;
}

function agentRevisionPath(id: string, revisionId: string): string {
  return `${agentPath(id)}/revisions/${encodeURIComponent(revisionId)}`;
}

export type AgentDefinitionApiContract = Pick<
  AdminControlApi,
  | "getAgentAccess"
  | "listAgentDefinitions"
  | "listAgentRevisions"
  | "readAgentRevision"
  | "createAgentDefinition"
  | "saveAgentRevision"
  | "restoreAgentDefinition"
  | "deactivateAgentDefinition"
  | "revokeAgentRevision"
  | "exportAgentConfiguration"
  | "validateAgentConfiguration"
  | "importAgentConfiguration"
> &
  Partial<
    Pick<
      AdminControlApi,
      | "readAgentCliOwnership"
      | "setAgentCliOwnership"
      | "readCliAgentPublication"
      | "confirmCliAgentPublication"
    >
  >;

function mcpDraftPath(id: string): string {
  return `/external-tools/mcp-drafts/${encodeURIComponent(id)}`;
}

export type ExternalToolApiContract = Pick<
  AdminControlApi,
  | "listExternalTools"
  | "createMcpDraft"
  | "updateMcpDraft"
  | "setMcpCredential"
  | "probeMcpDraft"
  | "publishMcpDraft"
  | "revokeToolBatch"
  | "previewHttpTool"
>;
export const adminControlOverviewQueryKey = ["admin-control", "overview"] as const;

function httpDraftPath(id: string) {
  return `/external-tools/http-drafts/${encodeURIComponent(id)}`;
}
export type HttpToolApi = Pick<
  AdminControlApi,
  | "listHttpTools"
  | "saveHttpDraft"
  | "setHttpCredential"
  | "tryHttpDraft"
  | "publishHttpDraft"
  | "revokeToolBatch"
>;
