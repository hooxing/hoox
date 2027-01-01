import { legacy } from "./i18n/message.js";
import { adminAuthorizationHeader } from "./admin-session.js";
import type {
  CreateSkillSubmissionRequest,
  PublishSkillSubmissionRequest,
  ReviewSkillSubmissionRequest,
  RevokeSkillSubmissionRequest,
  SkillPlatformRole,
  SkillSubmissionDto,
  SkillSubmissionFileRequest,
  SkillSubmissionPageDto,
  SubmitSkillSubmissionRequest,
} from "@hoox/protocol";

export type CreateSkillSubmissionInput = Omit<CreateSkillSubmissionRequest, "licenseSpdx"> & {
  readonly licenseSpdx?: string | undefined;
};

export type SkillSubmissionViewDto = Omit<SkillSubmissionDto, "licenseSpdx"> & {
  readonly licenseSpdx?: string | undefined;
  readonly versionLabel?: string | undefined;
};

export type SkillSubmissionViewPageDto = Omit<SkillSubmissionPageDto, "items"> & {
  readonly items: readonly SkillSubmissionViewDto[];
};

type SuccessEnvelope<T> = {
  readonly version: "v1";
  readonly requestId: string;
  readonly data: T;
};

type ErrorEnvelope = {
  readonly error?: {
    readonly code?: string;
    readonly retryable?: boolean;
  };
};

/** 写请求被有意丢弃（示例后台）时的错误码；真实服务端不返回它。页面据此结束操作，不显示错误或成功。 */
export const WRITE_DISCARDED_CODE = "SAMPLE_READ_ONLY";

export function isWriteDiscarded(reason: unknown): boolean {
  return reason instanceof AdminApiError && reason.code === WRITE_DISCARDED_CODE;
}

/** 供不保留错误码的客户端使用：命中时带错误码抛出，其余响应按原逻辑处理。 */
export async function throwIfWriteDiscarded(response: Response): Promise<void> {
  const body = (await response
    .clone()
    .json()
    .catch(() => undefined)) as ErrorEnvelope | undefined;
  if (body?.error?.code === WRITE_DISCARDED_CODE) {
    throw new AdminApiError("", response.status, false, WRITE_DISCARDED_CODE);
  }
}

const defaultFetcher: typeof fetch = (input, init) => globalThis.fetch(input, init);

export class AdminApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly code?: string,
    readonly fields?: readonly { path: string; code: string }[],
  ) {
    super(message);
    this.name = "AdminApiError";
  }
}

function safeErrorMessage(status: number): string {
  if (status === 400 || status === 422) return legacy("apiInvalidInput");
  if (status === 401) return legacy("apiSessionExpired");
  if (status === 403) return legacy("apiNoPermission");
  if (status === 404) return legacy("apiRequestNotFound");
  if (status === 409) return legacy("apiRequestStatusChanged");
  if (status === 413) return legacy("apiSkillPackageTooLarge");
  if (status === 429) return legacy("rateLimit");
  return legacy("apiServiceUnavailable");
}

function unwrap<T>(value: unknown): T {
  if (typeof value !== "object" || value === null || !("data" in value)) {
    throw new AdminApiError(legacy("apiUnreadableResponse"), 502, true);
  }
  return (value as SuccessEnvelope<T>).data;
}

function defaultIdempotencyKey(): string {
  return crypto.randomUUID();
}

export class SkillAdminApi {
  private readonly pendingIdempotencyKeys = new Map<string, string>();

  constructor(
    private readonly fetcher: typeof fetch = defaultFetcher,
    private readonly baseUrl = "/v1/admin/skill-submissions",
    private readonly createIdempotencyKey: () => string = defaultIdempotencyKey,
    private readonly authorizationHeader: () => string | undefined = adminAuthorizationHeader,
  ) {}

  private async request<T>(path = "", init: RequestInit = {}, endpoint = this.baseUrl): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    const authorizationHeader = this.authorizationHeader();
    if (authorizationHeader !== undefined) headers.set("Authorization", authorizationHeader);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    const method = init.method ?? "GET";
    let requestFingerprint: string | undefined;
    if (method !== "GET" && method !== "HEAD") {
      requestFingerprint = await fingerprintWriteRequest(method, path, init.body);
      let idempotencyKey = this.pendingIdempotencyKeys.get(requestFingerprint);
      if (idempotencyKey === undefined) {
        idempotencyKey = this.createIdempotencyKey();
        if (this.pendingIdempotencyKeys.size >= 32) {
          const oldest = this.pendingIdempotencyKeys.keys().next().value;
          if (oldest !== undefined) this.pendingIdempotencyKeys.delete(oldest);
        }
        this.pendingIdempotencyKeys.set(requestFingerprint, idempotencyKey);
      }
      // 网络失败或提交结果未知后，相同 method/path/body 的人工重试仍保持同一请求身份。
      headers.set("Idempotency-Key", idempotencyKey);
    }

    let response: Response;
    try {
      response = await this.fetcher(`${endpoint}${path}`, {
        ...init,
        credentials: "same-origin",
        headers,
      });
    } catch {
      throw new AdminApiError(legacy("apiNetworkError"), 0, true);
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = body as ErrorEnvelope | undefined;
      const retryable = error?.error?.retryable ?? response.status >= 500;
      if (requestFingerprint !== undefined && !retryable) {
        this.pendingIdempotencyKeys.delete(requestFingerprint);
      }
      // 服务端 message 可能含内部定位信息，管理员界面仅按稳定 HTTP 语义展示安全文案。
      throw new AdminApiError(
        safeErrorMessage(response.status),
        response.status,
        retryable,
        error?.error?.code,
      );
    }
    const result = unwrap<T>(body);
    if (requestFingerprint !== undefined) {
      this.pendingIdempotencyKeys.delete(requestFingerprint);
    }
    return result;
  }

  listSubmissions(cursor?: string): Promise<SkillSubmissionViewPageDto> {
    const query = new URLSearchParams({ limit: "100", latestOnly: "true" });
    if (cursor !== undefined) query.set("cursor", cursor);
    return this.request(`?${query.toString()}`);
  }

  getSubmission(submissionId: string): Promise<SkillSubmissionViewDto> {
    return this.request(`/${encodeURIComponent(submissionId)}`);
  }

  createSubmission(input: CreateSkillSubmissionInput): Promise<SkillSubmissionViewDto> {
    return this.request("", { method: "POST", body: JSON.stringify(input) });
  }

  submitSubmission(
    submissionId: string,
    input: SubmitSkillSubmissionRequest,
  ): Promise<SkillSubmissionViewDto> {
    return this.request(`/${encodeURIComponent(submissionId)}/submit`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  reviewSubmission(
    submissionId: string,
    input: ReviewSkillSubmissionRequest,
  ): Promise<SkillSubmissionViewDto> {
    return this.request(`/${encodeURIComponent(submissionId)}/review`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  publishSubmission(
    submissionId: string,
    input: PublishSkillSubmissionRequest,
  ): Promise<SkillSubmissionViewDto> {
    return this.request(`/${encodeURIComponent(submissionId)}/publish`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  revokeSubmission(
    submissionId: string,
    input: RevokeSkillSubmissionRequest,
  ): Promise<SkillSubmissionViewDto> {
    return this.request(`/${encodeURIComponent(submissionId)}/revoke`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  getPublicationAccess(): Promise<{
    readonly role: SkillPlatformRole;
    readonly namespaces: readonly string[];
  }> {
    return this.request("/v1/admin/control/skill-publication-access", {}, "");
  }

  listNamespaces(): Promise<readonly SkillNamespaceDto[]> {
    return this.request("/v1/admin/control/skill-namespaces", {}, "");
  }

  createNamespace(namespace: string): Promise<{ readonly namespace: string }> {
    return this.request(
      "/v1/admin/control/skill-namespaces",
      { method: "POST", body: JSON.stringify({ namespace }) },
      "",
    );
  }

  grantNamespace(namespace: string, userId: string): Promise<{ readonly granted: boolean }> {
    return this.request(
      `/v1/admin/control/skill-namespaces/${encodeURIComponent(namespace)}/publishers`,
      { method: "POST", body: JSON.stringify({ userId }) },
      "",
    );
  }

  revokeNamespace(namespace: string, userId: string): Promise<{ readonly revoked: boolean }> {
    return this.request(
      `/v1/admin/control/skill-namespaces/${encodeURIComponent(namespace)}/publishers/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
      "",
    );
  }
}

export interface SkillNamespaceDto {
  readonly namespace: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly publishers: readonly {
    readonly userId: string;
    readonly displayName?: string;
    readonly grantedBy: string;
    readonly grantedAt: string;
  }[];
}

async function fingerprintWriteRequest(
  method: string,
  path: string,
  body: BodyInit | null | undefined,
): Promise<string> {
  if (body !== undefined && body !== null && typeof body !== "string") {
    throw new AdminApiError(legacy("apiInvalidRequestBody"), 400, false);
  }
  const bytes = new TextEncoder().encode(`${method}\n${path}\n${body ?? ""}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}

export function resolvePackagePath(file: File): string {
  const relativePath = file.webkitRelativePath?.trim() ?? "";
  return (relativePath.length > 0 ? relativePath : file.name).replaceAll("\\", "/");
}

export function resolvePackagePaths(files: readonly File[]): readonly string[] {
  const selectedPaths = files.map(resolvePackagePath);
  const firstRoot = selectedPaths[0]?.split("/", 1)[0];
  const hasDirectoryPickerRoot =
    firstRoot !== undefined &&
    firstRoot.length > 0 &&
    selectedPaths.every((path) => path.startsWith(`${firstRoot}/`));
  // webkitdirectory 会把用户选中的目录名附在每个相对路径前；包协议要求根目录本身不入包。
  return selectedPaths.map((path) =>
    hasDirectoryPickerRoot ? path.slice(firstRoot.length + 1) : path,
  );
}

function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(chunks.join(""));
}

export async function filesToRequests(
  files: readonly File[],
): Promise<readonly SkillSubmissionFileRequest[]> {
  const packagePaths = resolvePackagePaths(files);
  const paths = new Set<string>();
  return Promise.all(
    files.map(async (file, index) => {
      const path = packagePaths[index];
      if (path === undefined || path.length === 0) {
        throw new AdminApiError(legacy("apiInvalidPackagePath"), 400, false);
      }
      if (paths.has(path)) throw new AdminApiError(legacy("apiDuplicatePath", path), 400, false);
      if (file.size === 0) throw new AdminApiError(legacy("apiEmptyFile", path), 400, false);
      paths.add(path);
      return {
        path,
        mediaType: file.type.trim() || "application/octet-stream",
        contentBase64: encodeBase64(await file.arrayBuffer()),
      };
    }),
  );
}

export type SkillAdminApiContract = Pick<
  SkillAdminApi,
  | "createSubmission"
  | "getSubmission"
  | "listSubmissions"
  | "publishSubmission"
  | "reviewSubmission"
  | "revokeSubmission"
  | "submitSubmission"
> &
  Partial<
    Pick<
      SkillAdminApi,
      | "getPublicationAccess"
      | "listNamespaces"
      | "createNamespace"
      | "grantNamespace"
      | "revokeNamespace"
    >
  >;
