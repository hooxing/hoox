import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  EvaluationRedesignErrorEnvelope,
  EvaluationRedesignRequest,
  EvaluationRedesignResponse,
} from "@hoox/protocol";
import { adminAuthorizationHeader } from "./admin-session.js";
import { AdminApiError } from "./api.js";

export type EvaluationRedesignErrorDetails = Extract<
  EvaluationRedesignErrorEnvelope,
  { readonly details: unknown }
>["details"];

export class EvaluationRedesignApiError extends AdminApiError {
  constructor(
    message: string,
    status: number,
    retryable: boolean,
    code?: string,
    readonly details?: EvaluationRedesignErrorDetails,
  ) {
    super(message, status, retryable, code);
    this.name = "EvaluationRedesignApiError";
  }
}

export interface EvaluationActualToolCall {
  readonly toolName: string;
  readonly arguments?: Readonly<Record<string, unknown>> | undefined;
}

export interface EvaluationActualArtifact {
  readonly name: string;
  readonly mediaType?: string | undefined;
}

export interface EvaluationBatchCaseP2Content {
  readonly actualToolCalls?: readonly EvaluationActualToolCall[] | undefined;
  readonly actualArtifacts?: readonly EvaluationActualArtifact[] | undefined;
}

export interface EvaluationBatchCaseP2Run {
  readonly tenantId?: string | undefined;
}

export interface EvaluationTrajectoryP2Page {
  readonly omittedDeltaCount?: number | undefined;
}

export interface EvaluationSuiteP2Summary {
  readonly usedDefinitionIds?: readonly string[] | undefined;
}

export interface EvaluationCaseExportResult {
  readonly content: string;
  readonly contentType: string;
  readonly contentVersion: number;
  readonly nextCursor?: string;
  readonly filename?: string;
}

export type EvaluationRedesignAgentApiContract = {
  readonly listAgentDefinitions: () => Promise<AdminAgentDefinitionList>;
  readonly listAgentRevisions: (id: string) => Promise<AdminAgentRevisionHistory>;
};

export interface EvaluationRedesignApiContract {
  listSuites(
    query?: EvaluationRedesignRequest<"listSuites">["query"],
    signal?: AbortSignal,
  ): Promise<EvaluationRedesignResponse<"listSuites">["data"]>;
  createSuite(
    body: EvaluationRedesignRequest<"createSuite">["body"],
  ): Promise<EvaluationRedesignResponse<"createSuite">["data"]>;
  getSuite(suiteId: string): Promise<EvaluationRedesignResponse<"getSuite">["data"]>;
  updateSuite(
    suiteId: string,
    body: EvaluationRedesignRequest<"updateSuite">["body"],
  ): Promise<EvaluationRedesignResponse<"updateSuite">["data"]>;
  archiveSuite(
    suiteId: string,
    expectedContentVersion: number,
  ): Promise<EvaluationRedesignResponse<"archiveSuite">["data"]>;
  listCases(
    suiteId: string,
    query?: EvaluationRedesignRequest<"listCases">["query"],
  ): Promise<EvaluationRedesignResponse<"listCases">["data"]>;
  updateCases(
    suiteId: string,
    body: EvaluationRedesignRequest<"updateCases">["body"],
  ): Promise<EvaluationRedesignResponse<"updateCases">["data"]>;
  importCaseFile(
    suiteId: string,
    query: EvaluationRedesignRequest<"importCaseFile">["query"],
    content: string,
  ): Promise<EvaluationRedesignResponse<"importCaseFile">["data"]>;
  exportCaseFile(
    suiteId: string,
    query: EvaluationRedesignRequest<"exportCaseFile">["query"],
    signal?: AbortSignal,
  ): Promise<EvaluationCaseExportResult>;
  listReviewerModels(): Promise<EvaluationRedesignResponse<"listReviewerModels">["data"]>;
  getImportSourceAccess(): Promise<EvaluationRedesignResponse<"getImportSourceAccess">["data"]>;
  searchImportSources(
    body: EvaluationRedesignRequest<"searchImportSources">["body"],
  ): Promise<EvaluationRedesignResponse<"searchImportSources">["data"]>;
  listImportTurns(
    tenantId: string,
    threadId: string,
  ): Promise<EvaluationRedesignResponse<"listImportTurns">["data"]>;
  previewImportSource(
    body: EvaluationRedesignRequest<"previewImportSource">["body"],
  ): Promise<EvaluationRedesignResponse<"previewImportSource">["data"]>;
  importSourceCase(
    suiteId: string,
    body: EvaluationRedesignRequest<"importSourceCase">["body"],
  ): Promise<EvaluationRedesignResponse<"importSourceCase">["data"]>;
  downloadAttachment(
    suiteId: string,
    caseId: string,
    copyId: string,
    signal?: AbortSignal,
  ): Promise<Blob>;
  previewBatch(
    suiteId: string,
    body: EvaluationRedesignRequest<"previewBatch">["body"],
  ): Promise<EvaluationRedesignResponse<"previewBatch">["data"]>;
  launchBatches(
    suiteId: string,
    body: EvaluationRedesignRequest<"launchBatches">["body"],
  ): Promise<EvaluationRedesignResponse<"launchBatches">["data"]>;
  listBatches(
    suiteId: string,
    query?: EvaluationRedesignRequest<"listBatches">["query"],
    signal?: AbortSignal,
  ): Promise<EvaluationRedesignResponse<"listBatches">["data"]>;
  getBatch(
    suiteId: string,
    batchId: string,
  ): Promise<EvaluationRedesignResponse<"getBatch">["data"]>;
  cancelBatch(
    suiteId: string,
    batchId: string,
  ): Promise<EvaluationRedesignResponse<"cancelBatch">["data"]>;
  getMatrix(
    suiteId: string,
    query?: EvaluationRedesignRequest<"getMatrix">["query"],
  ): Promise<EvaluationRedesignResponse<"getMatrix">["data"]>;
  getBatchCase(
    suiteId: string,
    batchId: string,
    caseId: string,
    signal?: AbortSignal,
  ): Promise<EvaluationRedesignResponse<"getBatchCase">["data"]>;
  getCaseTrajectory(
    suiteId: string,
    batchId: string,
    caseId: string,
    query?: EvaluationRedesignRequest<"getCaseTrajectory">["query"],
    signal?: AbortSignal,
  ): Promise<EvaluationRedesignResponse<"getCaseTrajectory">["data"]>;
  getGates(definitionId: string): Promise<EvaluationRedesignResponse<"getGates">["data"]>;
  replaceGates(
    definitionId: string,
    body: EvaluationRedesignRequest<"replaceGates">["body"],
  ): Promise<EvaluationRedesignResponse<"replaceGates">["data"]>;
  precheckGates(
    definitionId: string,
    revisionId: string,
  ): Promise<EvaluationRedesignResponse<"precheckGates">["data"]>;
  publishRevision(
    definitionId: string,
    revisionId: string,
    body: EvaluationRedesignRequest<"publishRevision">["body"],
  ): Promise<EvaluationRedesignResponse<"publishRevision">["data"]>;
}

interface SuccessEnvelope<T> {
  readonly data: T;
}

interface RawErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly retryable?: boolean;
  };
  readonly details?: EvaluationRedesignErrorDetails;
}

function safeStatusMessage(
  status: number,
  code?: string,
  details?: EvaluationRedesignErrorDetails,
): string {
  if (code === "EVALUATION_GATES_BLOCKED") return "存在未满足的阻断发布门槛，发布未生效。";
  if (details && typeof details === "object" && "kind" in details) {
    if (details.kind === "content_version") {
      return `评测集内容版本已更新至 v${details.currentContentVersion}，请先核对后再重试。`;
    }
    if (details.kind === "attachments_require_confirmation") {
      return `所选范围内有 ${details.affectedCaseCount} 条用例包含附件，请确认仅导出文本、名称与断言。`;
    }
    if (details.kind === "invalid_case_file") {
      return "批量导入文件存在格式或字段错误，请根据校验报告修正后重试。";
    }
  }
  if (status === 400) return "请求参数不符合要求，请检查填写内容。";
  if (status === 401) return "登录会话已失效，请重新登录。";
  if (status === 403) return "当前账号没有执行该操作的权限。";
  if (status === 404) return "目标评测资源不存在或已被移除。";
  if (status === 409) return "资源状态或版本已发生变化，请刷新后重试。";
  if (status === 413) return "请求内容或评测批次规模超出平台受理上限。";
  if (status === 415) return "不支持的文件媒体类型，请上传 CSV 或 JSONL 文件。";
  if (status === 503) return "评测控制服务或依赖暂时不可用，请稍后重试。";
  return "评测控制服务暂时不可用，请稍后重试。";
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

function parseFilename(disposition: string | null): string | undefined {
  if (!disposition) return undefined;
  const utf8Match = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const plainMatch = /filename="?([^";]+)"?/iu.exec(disposition);
  return plainMatch?.[1];
}

async function fingerprintWriteRequest(
  method: string,
  path: string,
  body: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(`${method}\n${path}\n${body}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}

export class EvaluationRedesignApi implements EvaluationRedesignApiContract {
  private readonly pendingIdempotencyKeys = new Map<string, string>();

  constructor(
    private readonly fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
    private readonly baseUrl = "/v1/admin/control",
    private readonly idempotencyKey: () => string = () => crypto.randomUUID(),
    private readonly authorizationHeader: () => string | undefined = adminAuthorizationHeader,
  ) {}

  private async resolveIdempotencyKey(
    method: string,
    path: string,
    body: string,
  ): Promise<{
    fingerprint: string;
    key: string;
  }> {
    const fingerprint = await fingerprintWriteRequest(method, path, body);
    let key = this.pendingIdempotencyKeys.get(fingerprint);
    if (key === undefined) {
      key = this.idempotencyKey();
      if (this.pendingIdempotencyKeys.size >= 32) {
        const oldest = this.pendingIdempotencyKeys.keys().next().value;
        if (oldest !== undefined) this.pendingIdempotencyKeys.delete(oldest);
      }
      this.pendingIdempotencyKeys.set(fingerprint, key);
    }
    return { fingerprint, key };
  }

  private async requestJson<T>(
    path: string,
    options: {
      readonly method?: string;
      readonly body?: string;
      readonly contentType?: string;
      readonly idempotent?: boolean;
      readonly headers?: Record<string, string>;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const method = options.method ?? "GET";
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    const authorization = this.authorizationHeader();
    if (authorization !== undefined) headers.set("Authorization", authorization);
    if (options.body !== undefined) {
      headers.set("Content-Type", options.contentType ?? "application/json");
    }
    let fingerprint: string | undefined;
    if (options.idempotent) {
      const resolved = await this.resolveIdempotencyKey(method, path, options.body ?? "");
      fingerprint = resolved.fingerprint;
      headers.set("Idempotency-Key", resolved.key);
    }
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        ...(options.body === undefined ? {} : { body: options.body }),
        credentials: "same-origin",
        cache: "no-store",
        signal: options.signal ?? null,
        headers,
      });
    } catch (caught) {
      if (options.signal?.aborted) throw caught;
      throw new EvaluationRedesignApiError("无法连接后台控制服务。", 0, true);
    }
    const parsed: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const failure = parsed as RawErrorEnvelope | undefined;
      const code = failure?.error?.code;
      const details = failure?.details;
      const retryable = failure?.error?.retryable ?? response.status >= 500;
      if (fingerprint !== undefined && !retryable) {
        this.pendingIdempotencyKeys.delete(fingerprint);
      }
      const message =
        response.status === 400 &&
        failure?.error?.message !== undefined &&
        !(details && "kind" in details && details.kind === "invalid_case_file")
          ? failure.error.message
          : safeStatusMessage(response.status, code, details);
      throw new EvaluationRedesignApiError(message, response.status, retryable, code, details);
    }
    if (typeof parsed !== "object" || parsed === null || !("data" in parsed)) {
      throw new EvaluationRedesignApiError("后台控制服务返回了无法识别的数据。", 502, true);
    }
    if (fingerprint !== undefined) {
      this.pendingIdempotencyKeys.delete(fingerprint);
    }
    return (parsed as SuccessEnvelope<T>).data;
  }

  listSuites(query: EvaluationRedesignRequest<"listSuites">["query"] = {}, signal?: AbortSignal) {
    return this.requestJson<EvaluationRedesignResponse<"listSuites">["data"]>(
      `/evaluation-suites${buildQuery(query)}`,
      signal ? { signal } : {},
    );
  }

  createSuite(body: EvaluationRedesignRequest<"createSuite">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"createSuite">["data"]>(
      "/evaluation-suites",
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  getSuite(suiteId: string) {
    return this.requestJson<EvaluationRedesignResponse<"getSuite">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}`,
    );
  }

  updateSuite(suiteId: string, body: EvaluationRedesignRequest<"updateSuite">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"updateSuite">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  }

  archiveSuite(suiteId: string, expectedContentVersion: number) {
    return this.requestJson<EvaluationRedesignResponse<"archiveSuite">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}`,
      {
        method: "DELETE",
        headers: { "If-Match": `"${expectedContentVersion}"` },
      },
    );
  }

  listCases(suiteId: string, query: EvaluationRedesignRequest<"listCases">["query"] = {}) {
    return this.requestJson<EvaluationRedesignResponse<"listCases">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/cases${buildQuery(query)}`,
    );
  }

  updateCases(suiteId: string, body: EvaluationRedesignRequest<"updateCases">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"updateCases">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/cases`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  }

  importCaseFile(
    suiteId: string,
    query: EvaluationRedesignRequest<"importCaseFile">["query"],
    content: string,
  ) {
    const contentType = query.format === "csv" ? "text/csv" : "application/x-ndjson";
    return this.requestJson<EvaluationRedesignResponse<"importCaseFile">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/cases/import${buildQuery(query)}`,
      {
        method: "POST",
        body: content,
        contentType,
        idempotent: query.mode === "commit",
      },
    );
  }

  async exportCaseFile(
    suiteId: string,
    query: EvaluationRedesignRequest<"exportCaseFile">["query"],
    signal?: AbortSignal,
  ): Promise<EvaluationCaseExportResult> {
    const headers = new Headers();
    headers.set(
      "Accept",
      query.format === "csv"
        ? "text/csv, application/json"
        : "application/x-ndjson, application/json",
    );
    const authorization = this.authorizationHeader();
    if (authorization !== undefined) headers.set("Authorization", authorization);
    let response: Response;
    try {
      response = await this.fetcher(
        `${this.baseUrl}/evaluation-suites/${encodeURIComponent(suiteId)}/cases/export${buildQuery(query)}`,
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: signal ?? null,
          headers,
        },
      );
    } catch (caught) {
      if (signal?.aborted) throw caught;
      throw new EvaluationRedesignApiError("无法连接后台控制服务。", 0, true);
    }
    if (!response.ok) {
      const parsed: unknown = await response.json().catch(() => undefined);
      const failure = parsed as RawErrorEnvelope | undefined;
      const code = failure?.error?.code;
      const details = failure?.details;
      const retryable = failure?.error?.retryable ?? response.status >= 500;
      throw new EvaluationRedesignApiError(
        safeStatusMessage(response.status, code, details),
        response.status,
        retryable,
        code,
        details,
      );
    }
    const content = await response.text();
    const versionHeader = response.headers.get("x-evaluation-content-version");
    const contentVersion = versionHeader
      ? Number.parseInt(versionHeader, 10)
      : query.contentVersion;
    const nextCursor = response.headers.get("x-evaluation-next-cursor") ?? undefined;
    const filename = parseFilename(response.headers.get("content-disposition"));
    return {
      content,
      contentType:
        response.headers.get("content-type") ??
        (query.format === "csv"
          ? "text/csv; charset=utf-8"
          : "application/x-ndjson; charset=utf-8"),
      contentVersion: Number.isFinite(contentVersion) ? contentVersion : query.contentVersion,
      ...(nextCursor === undefined ? {} : { nextCursor }),
      ...(filename === undefined ? {} : { filename }),
    };
  }

  listReviewerModels() {
    return this.requestJson<EvaluationRedesignResponse<"listReviewerModels">["data"]>(
      "/evaluations/reviewer-models",
    );
  }

  getImportSourceAccess() {
    return this.requestJson<EvaluationRedesignResponse<"getImportSourceAccess">["data"]>(
      "/evaluations/import-sources/access",
    );
  }

  searchImportSources(body: EvaluationRedesignRequest<"searchImportSources">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"searchImportSources">["data"]>(
      "/evaluations/import-sources/runs",
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  listImportTurns(tenantId: string, threadId: string) {
    return this.requestJson<EvaluationRedesignResponse<"listImportTurns">["data"]>(
      `/evaluations/import-sources/threads/${encodeURIComponent(tenantId)}/${encodeURIComponent(threadId)}/turns`,
    );
  }

  previewImportSource(body: EvaluationRedesignRequest<"previewImportSource">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"previewImportSource">["data"]>(
      "/evaluations/import-sources/preview",
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  importSourceCase(suiteId: string, body: EvaluationRedesignRequest<"importSourceCase">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"importSourceCase">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/import-case`,
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  async downloadAttachment(
    suiteId: string,
    caseId: string,
    copyId: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const headers = new Headers();
    const authorization = this.authorizationHeader();
    if (authorization !== undefined) headers.set("Authorization", authorization);
    let response: Response;
    try {
      response = await this.fetcher(
        `${this.baseUrl}/evaluation-suites/${encodeURIComponent(suiteId)}/cases/${encodeURIComponent(caseId)}/attachments/${encodeURIComponent(copyId)}/content`,
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: signal ?? null,
          headers,
        },
      );
    } catch (caught) {
      if (signal?.aborted) throw caught;
      throw new EvaluationRedesignApiError("无法连接后台控制服务。", 0, true);
    }
    if (!response.ok) {
      const parsed: unknown = await response.json().catch(() => undefined);
      const failure = parsed as RawErrorEnvelope | undefined;
      throw new EvaluationRedesignApiError(
        safeStatusMessage(response.status, failure?.error?.code, failure?.details),
        response.status,
        failure?.error?.retryable ?? response.status >= 500,
        failure?.error?.code,
        failure?.details,
      );
    }
    return response.blob();
  }

  previewBatch(suiteId: string, body: EvaluationRedesignRequest<"previewBatch">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"previewBatch">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batch-preview`,
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  launchBatches(suiteId: string, body: EvaluationRedesignRequest<"launchBatches">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"launchBatches">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batches`,
      { method: "POST", body: JSON.stringify(body), idempotent: true },
    );
  }

  listBatches(
    suiteId: string,
    query: EvaluationRedesignRequest<"listBatches">["query"] = {},
    signal?: AbortSignal,
  ) {
    return this.requestJson<EvaluationRedesignResponse<"listBatches">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batches${buildQuery(query)}`,
      signal ? { signal } : {},
    );
  }

  getBatch(suiteId: string, batchId: string) {
    return this.requestJson<EvaluationRedesignResponse<"getBatch">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batches/${encodeURIComponent(batchId)}`,
    );
  }

  cancelBatch(suiteId: string, batchId: string) {
    return this.requestJson<EvaluationRedesignResponse<"cancelBatch">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batches/${encodeURIComponent(batchId)}`,
      { method: "DELETE" },
    );
  }

  getMatrix(suiteId: string, query: EvaluationRedesignRequest<"getMatrix">["query"] = {}) {
    return this.requestJson<EvaluationRedesignResponse<"getMatrix">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/matrix${buildQuery(query)}`,
    );
  }

  getBatchCase(suiteId: string, batchId: string, caseId: string, signal?: AbortSignal) {
    return this.requestJson<EvaluationRedesignResponse<"getBatchCase">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batches/${encodeURIComponent(batchId)}/cases/${encodeURIComponent(caseId)}`,
      { ...(signal === undefined ? {} : { signal }) },
    );
  }

  getCaseTrajectory(
    suiteId: string,
    batchId: string,
    caseId: string,
    query: EvaluationRedesignRequest<"getCaseTrajectory">["query"] = {},
    signal?: AbortSignal,
  ) {
    return this.requestJson<EvaluationRedesignResponse<"getCaseTrajectory">["data"]>(
      `/evaluation-suites/${encodeURIComponent(suiteId)}/batches/${encodeURIComponent(batchId)}/cases/${encodeURIComponent(caseId)}/trajectory${buildQuery(query)}`,
      { ...(signal === undefined ? {} : { signal }) },
    );
  }

  getGates(definitionId: string) {
    return this.requestJson<EvaluationRedesignResponse<"getGates">["data"]>(
      `/agent-definitions/${encodeURIComponent(definitionId)}/evaluation-gates`,
    );
  }

  replaceGates(definitionId: string, body: EvaluationRedesignRequest<"replaceGates">["body"]) {
    return this.requestJson<EvaluationRedesignResponse<"replaceGates">["data"]>(
      `/agent-definitions/${encodeURIComponent(definitionId)}/evaluation-gates`,
      { method: "PUT", body: JSON.stringify(body), idempotent: true },
    );
  }

  precheckGates(definitionId: string, revisionId: string) {
    return this.requestJson<EvaluationRedesignResponse<"precheckGates">["data"]>(
      `/agent-definitions/${encodeURIComponent(definitionId)}/revisions/${encodeURIComponent(revisionId)}/evaluation-gates`,
    );
  }

  publishRevision(
    definitionId: string,
    revisionId: string,
    body: EvaluationRedesignRequest<"publishRevision">["body"],
  ) {
    return this.requestJson<EvaluationRedesignResponse<"publishRevision">["data"]>(
      `/agent-definitions/${encodeURIComponent(definitionId)}/revisions/${encodeURIComponent(revisionId)}/publish`,
      { method: "POST", body: JSON.stringify(body), idempotent: true },
    );
  }
}

export const defaultEvaluationRedesignApi = new EvaluationRedesignApi();
