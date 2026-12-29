import {
  adminRunScreeningPath,
  type RunScreeningBatch,
  type RunScreeningBatchListQuery,
  type RunScreeningBatchPage,
  type RunScreeningDetail,
  type RunScreeningGroup,
  type RunScreeningGroupEstimate,
  type RunScreeningGroupPage,
  type RunScreeningGroupResultPage,
  type RunScreeningGroupResultQuery,
  type RunScreeningGroupScope,
  type RunScreeningPageQuery,
  type RunScreeningResultPage,
  type RunScreeningReview,
  type RunScreeningScope,
  type RunScreeningSettings,
  type RunScreeningSettingsWrite,
  type RunScreeningTrend,
  type RunScreeningTrendQuery,
} from "@hoox/protocol";
import { adminAuthorizationHeader } from "./admin-session.js";
import { AdminApiError } from "./api.js";
import { legacy } from "./i18n/message.js";

export interface RunScreeningApiContract {
  getSettings(): Promise<RunScreeningSettings>;
  trends(tenantId: string, query: RunScreeningTrendQuery): Promise<RunScreeningTrend>;
  saveSettings(input: RunScreeningSettingsWrite): Promise<RunScreeningSettings>;
  previewGroup(
    scope: RunScreeningGroupScope,
    signal?: AbortSignal,
  ): Promise<RunScreeningGroupEstimate>;
  launchGroup(
    scope: RunScreeningGroupScope,
    confirmation: string,
    idempotencyKey: string,
  ): Promise<RunScreeningGroup>;
  listGroups(query?: RunScreeningBatchListQuery): Promise<RunScreeningGroupPage>;
  getGroup(groupId: string): Promise<RunScreeningGroup>;
  listGroupResults(
    groupId: string,
    query?: RunScreeningGroupResultQuery,
  ): Promise<RunScreeningGroupResultPage>;
  cancelGroup(groupId: string): Promise<RunScreeningGroup>;
  launch(scope: RunScreeningScope, idempotencyKey?: string): Promise<RunScreeningBatch>;
  listBatches(tenantId: string, query?: RunScreeningBatchListQuery): Promise<RunScreeningBatchPage>;
  getBatch(tenantId: string, batchId: string): Promise<RunScreeningBatch>;
  listResults(
    tenantId: string,
    batchId: string,
    query?: RunScreeningPageQuery,
  ): Promise<RunScreeningResultPage>;
  cancelBatch(tenantId: string, batchId: string): Promise<RunScreeningBatch>;
  reviewRun(
    tenantId: string,
    runId: string,
    review: RunScreeningReview,
  ): Promise<RunScreeningDetail>;
}

export function createScreeningIdempotencyKey(): string {
  const raw =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `scr-${raw}`;
}

function messageFor(status: number, serverMessage?: string): string {
  const trimmed = serverMessage?.trim();
  if (status === 400 && trimmed) return trimmed;
  if (status === 400) return legacy("filtersInvalid");
  if (status === 401 || status === 403) return legacy("noPermissionAction");
  if (status === 404) return legacy("runNotFound");
  if (status === 409) return legacy("configUpdatedRefresh");
  return legacy("adminServiceUnavailableRetry");
}

function pageQueryString(query?: RunScreeningBatchListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.agentDefinitionId) params.set("agentDefinitionId", query.agentDefinitionId);
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export class RunScreeningApi implements RunScreeningApiContract {
  constructor(
    private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
    private readonly baseUrl = adminRunScreeningPath,
    private readonly authorizationHeader: () => string | undefined = adminAuthorizationHeader,
  ) {}

  getSettings(): Promise<RunScreeningSettings> {
    return this.request("/settings");
  }

  trends(tenantId: string, query: RunScreeningTrendQuery): Promise<RunScreeningTrend> {
    const params = new URLSearchParams();
    if (query.days !== undefined) params.set("days", String(query.days));
    if (query.agentDefinitionId) params.set("agentDefinitionId", query.agentDefinitionId);
    if (query.origin) params.set("origin", query.origin);
    if (query.questionSetVersion) params.set("questionSetVersion", query.questionSetVersion);
    return this.request(`/${encodeURIComponent(tenantId)}/trends?${params}`);
  }

  saveSettings(input: RunScreeningSettingsWrite): Promise<RunScreeningSettings> {
    return this.request("/settings", { method: "PUT", body: JSON.stringify(input) });
  }

  previewGroup(
    scope: RunScreeningGroupScope,
    signal?: AbortSignal,
  ): Promise<RunScreeningGroupEstimate> {
    return this.request("/groups/preview", {
      method: "POST",
      body: JSON.stringify(scope),
      ...(signal ? { signal } : {}),
    });
  }

  launchGroup(
    scope: RunScreeningGroupScope,
    confirmation: string,
    idempotencyKey: string,
  ): Promise<RunScreeningGroup> {
    return this.request("/groups", {
      method: "POST",
      body: JSON.stringify({ ...scope, confirmation }),
      headers: { "Idempotency-Key": idempotencyKey },
    });
  }

  listGroups(query?: RunScreeningBatchListQuery): Promise<RunScreeningGroupPage> {
    return this.request(`/groups${pageQueryString(query)}`);
  }

  getGroup(groupId: string): Promise<RunScreeningGroup> {
    return this.request(`/groups/${encodeURIComponent(groupId)}`);
  }

  listGroupResults(
    groupId: string,
    query?: RunScreeningGroupResultQuery,
  ): Promise<RunScreeningGroupResultPage> {
    return this.request(`/groups/${encodeURIComponent(groupId)}/results${pageQueryString(query)}`);
  }

  cancelGroup(groupId: string): Promise<RunScreeningGroup> {
    return this.request(`/groups/${encodeURIComponent(groupId)}/cancel`, { method: "POST" });
  }

  launch(
    scope: RunScreeningScope,
    idempotencyKey = createScreeningIdempotencyKey(),
  ): Promise<RunScreeningBatch> {
    return this.request("", {
      method: "POST",
      body: JSON.stringify(scope),
      headers: { "Idempotency-Key": idempotencyKey },
    });
  }

  listBatches(
    tenantId: string,
    query?: RunScreeningBatchListQuery,
  ): Promise<RunScreeningBatchPage> {
    return this.request(`/${encodeURIComponent(tenantId)}/batches${pageQueryString(query)}`);
  }

  getBatch(tenantId: string, batchId: string): Promise<RunScreeningBatch> {
    return this.request(`/${encodeURIComponent(tenantId)}/batches/${encodeURIComponent(batchId)}`);
  }

  listResults(
    tenantId: string,
    batchId: string,
    query?: RunScreeningPageQuery,
  ): Promise<RunScreeningResultPage> {
    return this.request(
      `/${encodeURIComponent(tenantId)}/batches/${encodeURIComponent(batchId)}/results${pageQueryString(query)}`,
    );
  }

  cancelBatch(tenantId: string, batchId: string): Promise<RunScreeningBatch> {
    return this.request(
      `/${encodeURIComponent(tenantId)}/batches/${encodeURIComponent(batchId)}/cancel`,
      { method: "POST" },
    );
  }

  reviewRun(
    tenantId: string,
    runId: string,
    review: RunScreeningReview,
  ): Promise<RunScreeningDetail> {
    return this.request(`/${encodeURIComponent(tenantId)}/runs/${encodeURIComponent(runId)}`, {
      method: "PATCH",
      body: JSON.stringify(review),
    });
  }

  private async request<T>(
    path: string,
    options: {
      readonly method?: string;
      readonly body?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    const authorization = this.authorizationHeader();
    if (authorization !== undefined) headers.set("Authorization", authorization);
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) headers.set(key, value);
    }
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: options.method ?? "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers,
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch {
      throw new AdminApiError(legacy("adminServiceUnreachable"), 0, true);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const failure = body as { error?: { code?: string; message?: string } } | undefined;
      throw new AdminApiError(
        messageFor(response.status, failure?.error?.message),
        response.status,
        response.status >= 500,
        failure?.error?.code,
      );
    }
    if (typeof body !== "object" || body === null || !("data" in body)) {
      throw new AdminApiError(legacy("adminServiceBadData"), 502, true);
    }
    return (body as { readonly data: T }).data;
  }
}

export const defaultRunScreeningApi: RunScreeningApiContract = new RunScreeningApi();
