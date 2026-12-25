import { legacy } from "./i18n/message.js";
import type { InternalTrajectoryEventV1 } from "@hoox/trajectory";
import type {
  RunFeedbackDto,
  RunScreeningDetail,
  RunScreeningFilters,
  RunScreeningSummary,
} from "@hoox/protocol";
import { adminAuthorizationHeader } from "./admin-session.js";
import { AdminApiError } from "./api.js";

export const runStatuses = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type RunStatus = (typeof runStatuses)[number];
export const runOrigins = ["normal", "playground", "evaluation", "api"] as const;
export type RunOrigin = (typeof runOrigins)[number];

export interface RunUsageDto {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  /** 缺省表示未上报（历史 Run）；0 表示 Provider 上报为 0。 */
  readonly cacheWriteTokens?: number;
  readonly generationDurationMs: number;
}

export interface RunSummaryDto {
  readonly tenantId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly threadTitle: string;
  readonly userInput?: string;
  readonly userEmail?: string;
  readonly userDisplayName?: string;
  readonly userSource?: "api_mapping";
  readonly conversationCreatorEmail?: string;
  readonly conversationCreatorDisplayName?: string;
  readonly agentDisplayName?: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly agentDefinitionId: string | null;
  readonly agentRevisionId: string | null;
  readonly agentRevisionNumber?: number;
  readonly agentRevisionStatus?: string;
  readonly agentRevisionNotes?: string;
  readonly origin: string | null;
  readonly attemptCount: number;
  readonly latestAttemptId?: string;
  readonly latestAttemptStatus?: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly durationMs?: number;
  readonly modelCalls: number;
  readonly toolCalls: number;
  readonly failedToolCalls: number;
  readonly errorCount: number;
  readonly usage: RunUsageDto;
  readonly screening?: RunScreeningSummary;
}

export interface RunAttemptDto {
  readonly attemptId: string;
  readonly status: string;
  readonly stage: string;
  readonly createdAt: string;
  readonly finishedAt?: string;
  readonly modelFailure?: RunModelFailureDto;
}

export interface RunModelFailureDto {
  readonly category:
    | "quota_exhausted"
    | "invalid_credentials"
    | "rate_limited"
    | "provider_unavailable"
    | "timeout"
    | "request_rejected";
  readonly httpStatus?: number;
  readonly providerCode?: string;
  readonly providerMessage?: string;
}

export interface RunTimelineRecordDto {
  readonly id: string;
  readonly sequence: number;
  readonly endSequence: number;
  readonly step?: number;
  readonly kind: string;
  readonly event: string;
  readonly summary: string;
  readonly status: string;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly durationMs?: number;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface RunTimelineDto {
  readonly records: readonly RunTimelineRecordDto[];
  readonly stats: {
    readonly eventCount: number;
    readonly recordCount: number;
    readonly modelSteps: number;
    readonly toolCalls: number;
    readonly failedToolCalls: number;
    readonly errors: number;
    readonly durationMs?: number;
  };
}

export interface RunPageDto {
  readonly items: readonly RunSummaryDto[];
  readonly nextCursor?: string;
  readonly contentAccess: boolean;
  /** 仅首页返回：当前条件下有已归档对话的运行未列出。 */
  readonly archivedHidden?: boolean;
  readonly qualityCoverage?: { readonly judged: number; readonly unjudged: number };
  readonly auditId?: string;
}

export interface RunDetailDto {
  readonly run: Omit<RunSummaryDto, "screening"> & {
    readonly attempts: readonly RunAttemptDto[];
    readonly feedback?: readonly RunFeedbackDto[];
    readonly screening?: RunScreeningDetail;
  };
  readonly attemptId?: string;
  readonly timeline: RunTimelineDto;
  readonly contentAccess: boolean;
}

export interface RunTrajectoryRecordDto {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionLabel: string;
  readonly turn: number;
  readonly lane: "input" | "model" | "tools";
  readonly kind: string;
  readonly label: string;
  readonly summary: string;
  readonly startedAt: string;
  readonly monotonicOffsetMs: number;
  readonly durationMs: number | null;
  readonly isError: boolean;
  readonly detail: unknown;
  readonly usage?: Readonly<{
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  }>;
}

export interface RunTrajectoryPageDto {
  readonly events: readonly (InternalTrajectoryEventV1 & {
    readonly agentThreadId: string;
    readonly agentTurnId: string;
    readonly truncated?: boolean;
  })[];
  readonly bytes: number;
  readonly nextCursor?: string;
  readonly hasMore: boolean;
}

export interface RunTrajectoryDto {
  readonly records: readonly RunTrajectoryRecordDto[];
  readonly partial: boolean;
  readonly loadedEvents: number;
  readonly loadedBytes: number;
  readonly truncatedEvents: number;
  readonly missingEvents: number;
  readonly stats: Readonly<{
    turns: number;
    calls: number;
    failedCalls: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    modelDurationMs: number;
    outputTokensPerSecond: number | null;
    cacheHitRate: number | null;
    durationMs: number;
    contextWindowTokens?: number;
  }>;
}

export interface RunContentDto extends RunDetailDto {
  readonly auditId: string;
}

export interface RunListFilters extends RunScreeningFilters {
  readonly tenantId?: string;
  readonly status?: RunStatus;
  readonly createdFrom?: string;
  readonly createdTo?: string;
  readonly agentDefinitionId?: string;
  readonly agentRevisionId?: string;
  /** `formal` 为用户端与 API 两类来源。 */
  readonly origin?: RunOrigin | "formal";
  readonly excludeArchived?: boolean;
  readonly search?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface RunExplorerApiContract {
  listRuns(filters: RunListFilters): Promise<RunPageDto>;
  getRun(tenantId: string, runId: string, attemptId?: string): Promise<RunDetailDto>;
  /** 每次调用都会在服务端写入一条正文访问审计；结果不得进入跨页面缓存。 */
  readRunContent(tenantId: string, runId: string, attemptId?: string): Promise<RunContentDto>;
  readTrajectory?(
    tenantId: string,
    runId: string,
    attemptId: string,
    cursor?: string,
  ): Promise<RunTrajectoryPageDto>;
}

function messageFor(status: number): string {
  if (status === 400) return legacy("filtersInvalid");
  if (status === 401 || status === 403) return legacy("noPermissionAction");
  if (status === 404) return legacy("runNotFound");
  return legacy("adminServiceUnavailableRetry");
}

export class RunExplorerApi implements RunExplorerApiContract {
  constructor(
    private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
    private readonly baseUrl = "/v1/admin/control",
    private readonly authorizationHeader: () => string | undefined = adminAuthorizationHeader,
  ) {}

  listRuns(filters: RunListFilters): Promise<RunPageDto> {
    return this.request("/runs", { method: "POST", body: JSON.stringify(filters) });
  }

  getRun(tenantId: string, runId: string, attemptId?: string): Promise<RunDetailDto> {
    return this.request(`${runPath(tenantId, runId)}${attemptQuery(attemptId)}`);
  }

  readRunContent(tenantId: string, runId: string, attemptId?: string): Promise<RunContentDto> {
    return this.request(`${runPath(tenantId, runId)}/content${attemptQuery(attemptId)}`);
  }

  readTrajectory(
    tenantId: string,
    runId: string,
    attemptId: string,
    cursor?: string,
  ): Promise<RunTrajectoryPageDto> {
    const query = new URLSearchParams({ attemptId });
    if (cursor !== undefined) query.set("cursor", cursor);
    return this.request(`${runPath(tenantId, runId)}/trajectory?${query.toString()}`);
  }

  private async request<T>(
    path: string,
    requestOptions: { method?: string; body?: string } = {},
  ): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    const authorization = this.authorizationHeader();
    if (authorization !== undefined) headers.set("Authorization", authorization);
    if (requestOptions.body !== undefined) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: requestOptions.method ?? "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers,
        ...(requestOptions.body === undefined ? {} : { body: requestOptions.body }),
      });
    } catch {
      throw new AdminApiError(legacy("adminServiceUnreachable"), 0, true);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const failure = body as { error?: { code?: string } } | undefined;
      throw new AdminApiError(
        messageFor(response.status),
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

function runPath(tenantId: string, runId: string): string {
  return `/runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`;
}

function attemptQuery(attemptId: string | undefined): string {
  return attemptId === undefined ? "" : `?attemptId=${encodeURIComponent(attemptId)}`;
}
