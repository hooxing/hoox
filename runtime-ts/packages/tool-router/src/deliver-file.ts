import type {
  ArtifactExecutionAuthorization,
  ArtifactExecutionAuthorizationVerifierPort,
} from "@hoox/artifact";
import {
  SimpleDeliveryCleanupResultUnknownError,
  SimpleDeliveryCommitResultUnknownError,
} from "@hoox/artifact";
import {
  type ArtifactId,
  digestCanonical,
  type ExecutionPhaseTimingObserver,
  measureExecutionPhase,
  type ResourceVersionId,
  type Sha256Digest,
} from "@hoox/domain";
import type { ExecutionScope, ExternalEffectCall, SandboxSessionRef } from "@hoox/run-contracts";
import { WorkspaceDependencyError, workspaceRelativePath } from "@hoox/workspace";
import { Value } from "typebox/value";
import {
  type DeliverFileToolArguments,
  DeliverFileToolArgumentsSchema,
} from "./deliver-file-tool.js";

export interface DeliverFileSessionBinding {
  readonly scope: ExecutionScope;
  readonly attemptId: string;
  readonly sandbox: SandboxSessionRef;
}

export interface DeliverFileEffectAuthorizer {
  authorizeToolEffect(call: ExternalEffectCall): Promise<ArtifactExecutionAuthorization>;
}

export type DeliverFileReadResult =
  | { readonly outcome: "found"; readonly relativePath: string; readonly body: Uint8Array }
  | { readonly outcome: "not_found" | "not_regular" | "too_large" | "unavailable" };

/** 该端口只能读取绑定到当前 Run 的沙箱文件。 */
export interface DeliverFileSourcePort {
  read(input: {
    readonly binding: DeliverFileSessionBinding;
    readonly absolutePath: string;
    readonly signal?: AbortSignal;
  }): Promise<DeliverFileReadResult>;
}

export interface DeliveredFilePublication {
  readonly artifactId: ArtifactId;
  readonly resourceVersionId: ResourceVersionId;
  readonly name: string;
  readonly size: number;
  readonly sha256: Sha256Digest;
  readonly mediaType: string;
}

export interface DeliverFilePublicationPort {
  publish(input: {
    readonly authorization: ArtifactExecutionAuthorization;
    readonly idempotencyKey: string;
    readonly toolArgsDigest: Sha256Digest;
    readonly sourcePath: string;
    readonly name: string;
    readonly body: Uint8Array;
    readonly phaseTiming?: ExecutionPhaseTimingObserver;
  }): Promise<DeliveredFilePublication>;
}

export type DeliverFileSuccess = Readonly<{
  status: "published";
  artifact_id: ArtifactId;
  resource_version_id: ResourceVersionId;
  name: string;
  size: number;
  sha256: Sha256Digest;
  media_type: string;
  download_ready: true;
}>;

export type DeliverFileErrorCode =
  | "INVALID_ARGUMENT"
  | "FILE_NOT_FOUND"
  | "NOT_REGULAR_FILE"
  | "DELIVERY_FILE_TOO_LARGE"
  | "DELIVERY_SANDBOX_UNAVAILABLE"
  | "DELIVERY_FILE_READ_FAILED"
  | "NOT_AUTHORIZED"
  | "PUBLICATION_FAILED"
  | "PUBLICATION_RESULT_UNKNOWN"
  | "CLEANUP_RESULT_UNKNOWN"
  | "SERVICE_UNAVAILABLE";

export class DeliverFileError extends Error {
  constructor(
    readonly code: DeliverFileErrorCode,
    message: string,
    readonly correctable: boolean,
    readonly fatal = false,
  ) {
    super(message);
    this.name = "DeliverFileError";
  }
}

export interface DeliverFileFailureProjection {
  readonly status: "failed";
  readonly code: DeliverFileErrorCode;
  readonly message: string;
  readonly correctable: boolean;
  /** true 时 Tool 层必须先持久化 failed tool_result，再拒绝本轮模型 continuation。 */
  readonly fatal: boolean;
}

export function projectDeliverFileError(error: unknown): DeliverFileFailureProjection {
  const safe =
    error instanceof DeliverFileError
      ? error
      : new DeliverFileError(
          "SERVICE_UNAVAILABLE",
          "交付发生异常。请告知用户文件尚未交付，并将本次运行交给管理员排查。",
          false,
        );
  return Object.freeze({
    status: "failed",
    code: safe.code,
    message: safe.message,
    correctable: safe.correctable,
    fatal: safe.fatal,
  });
}

export interface DeliverFileToolRouterPort {
  deliverFile(input: {
    readonly callId: string;
    readonly arguments: unknown;
    readonly signal?: AbortSignal;
  }): Promise<DeliverFileSuccess>;
  projectError(error: unknown): Readonly<DeliverFileFailureProjection>;
}

export interface DeliverFileToolRouterFactoryPort {
  create(input: {
    readonly binding: DeliverFileSessionBinding;
    readonly authorizer: DeliverFileEffectAuthorizer;
    readonly phaseTiming?: ExecutionPhaseTimingObserver;
  }): DeliverFileToolRouterPort;
}

export class DeliverFileToolRouterFactory implements DeliverFileToolRouterFactoryPort {
  constructor(
    private readonly dependencies: {
      readonly source: DeliverFileSourcePort;
      readonly publications: DeliverFilePublicationPort;
      readonly authorizationVerifier: ArtifactExecutionAuthorizationVerifierPort;
    },
  ) {}

  create(input: {
    readonly binding: DeliverFileSessionBinding;
    readonly authorizer: DeliverFileEffectAuthorizer;
    readonly phaseTiming?: ExecutionPhaseTimingObserver;
  }): DeliverFileToolRouterPort {
    return new DeliverFileToolRouter({ ...this.dependencies, ...input });
  }
}

class DeliverFileToolRouter implements DeliverFileToolRouterPort {
  readonly #consumedPermitIds = new Set<string>();

  projectError = projectDeliverFileError;

  constructor(
    private readonly options: {
      readonly binding: DeliverFileSessionBinding;
      readonly authorizer: DeliverFileEffectAuthorizer;
      readonly phaseTiming?: ExecutionPhaseTimingObserver;
      readonly source: DeliverFileSourcePort;
      readonly publications: DeliverFilePublicationPort;
      readonly authorizationVerifier: ArtifactExecutionAuthorizationVerifierPort;
    },
  ) {}

  async deliverFile(input: {
    readonly callId: string;
    readonly arguments: unknown;
    readonly signal?: AbortSignal;
  }): Promise<DeliverFileSuccess> {
    const args = decodeArguments(input.arguments);
    const argsDigest = digestCanonical(args);
    // durable tool_call 与一次性许可必须先形成；之后的路径/name 业务校验即使失败也能配对 tool_result。
    const authorization = await this.#authorize(input.callId, argsDigest, input.signal);
    const relativePath = absoluteWorkspacePath(args.path);
    const name = normalizeName(args.name ?? basename(relativePath));
    let source: DeliverFileReadResult;
    try {
      source = await measureExecutionPhase(
        this.options.phaseTiming,
        "file_read",
        () =>
          this.options.source.read({
            binding: this.options.binding,
            absolutePath: args.path,
            ...(input.signal === undefined ? {} : { signal: input.signal }),
          }),
        { toolCallId: input.callId, toolName: "deliver_file" },
      );
    } catch (error) {
      if (
        error instanceof WorkspaceDependencyError &&
        error.dependencyCode === "FILE_LIMIT_EXCEEDED"
      ) {
        throw fileTooLarge();
      }
      throw fileReadFailed();
    }
    if (source.outcome === "not_found") {
      throw new DeliverFileError("FILE_NOT_FOUND", `Sandbox 文件不存在：${args.path}`, true);
    }
    if (source.outcome === "not_regular") {
      throw new DeliverFileError(
        "NOT_REGULAR_FILE",
        `Sandbox 路径不是普通文件：${args.path}`,
        true,
      );
    }
    if (source.outcome === "too_large") throw fileTooLarge();
    if (source.outcome !== "found" || source.relativePath !== relativePath) throw fileReadFailed();
    if (input.signal?.aborted) throw notAuthorized();
    try {
      const published = await this.options.publications.publish({
        authorization,
        idempotencyKey: input.callId,
        toolArgsDigest: argsDigest,
        sourcePath: source.relativePath,
        name,
        body: source.body,
        ...(this.options.phaseTiming === undefined
          ? {}
          : { phaseTiming: this.options.phaseTiming }),
      });
      return Object.freeze({
        status: "published",
        artifact_id: published.artifactId,
        resource_version_id: published.resourceVersionId,
        name: published.name,
        size: published.size,
        sha256: published.sha256,
        media_type: published.mediaType,
        download_ready: true,
      });
    } catch (error) {
      if (error instanceof DeliverFileError) throw error;
      if (error instanceof SimpleDeliveryCommitResultUnknownError) {
        throw new DeliverFileError(
          "PUBLICATION_RESULT_UNKNOWN",
          "文件发布结果未知，需要恢复后确认",
          false,
          true,
        );
      }
      if (error instanceof SimpleDeliveryCleanupResultUnknownError) {
        throw new DeliverFileError(
          "CLEANUP_RESULT_UNKNOWN",
          "文件发布清理结果未知，需要恢复后确认",
          false,
          true,
        );
      }
      throw new DeliverFileError(
        "PUBLICATION_FAILED",
        "文件已读取，但未能保存为交付物。请告知用户交付失败，并将本次运行交给管理员排查。",
        false,
      );
    }
  }

  async #authorize(callId: string, argsDigest: Sha256Digest, signal?: AbortSignal) {
    if (!validCallId(callId) || signal?.aborted) throw notAuthorized();
    let authorization: ArtifactExecutionAuthorization;
    try {
      authorization = await this.options.authorizer.authorizeToolEffect({
        callId,
        toolName: "deliver_file",
        argsDigest,
      });
      this.options.authorizationVerifier.assert(authorization, {
        toolName: "deliver_file",
        argsDigest,
        attemptId: this.options.binding.attemptId,
        scope: this.options.binding.scope,
      });
    } catch {
      throw notAuthorized();
    }
    if (
      authorization.callId !== callId ||
      this.#consumedPermitIds.has(authorization.permitId) ||
      signal?.aborted
    ) {
      throw notAuthorized();
    }
    this.#consumedPermitIds.add(authorization.permitId);
    return authorization;
  }
}

function decodeArguments(value: unknown): DeliverFileToolArguments {
  if (!Value.Check(DeliverFileToolArgumentsSchema, value)) throw invalidArgument();
  return Object.freeze({ ...(value as DeliverFileToolArguments) });
}

function absoluteWorkspacePath(value: string): string {
  if (!value.startsWith("/workspace/") || value.includes("\\") || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw invalidArgument();
  }
  try {
    return workspaceRelativePath(value.slice("/workspace/".length));
  } catch {
    throw invalidArgument();
  }
}

function basename(relativePath: string): string {
  const name = relativePath.split("/").at(-1);
  if (name === undefined) throw invalidArgument();
  return name;
}

function normalizeName(value: string): string {
  if (
    value.trim() !== value ||
    value.normalize("NFC") !== value ||
    /[\p{Cc}\p{Cf}]/u.test(value) ||
    value.includes("/") ||
    value.includes("\\") ||
    Buffer.byteLength(value, "utf8") > 255
  ) {
    throw new DeliverFileError(
      "INVALID_ARGUMENT",
      "交付名称无效，请使用不带目录、UTF-8 编码不超过 255 字节的文件名。",
      true,
    );
  }
  return value;
}

function validCallId(value: string): boolean {
  return value.length >= 1 && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9_./|:-]*$/u.test(value);
}

function invalidArgument(): DeliverFileError {
  return new DeliverFileError("INVALID_ARGUMENT", "path 必须是 /workspace 下的文件绝对路径", true);
}

function notAuthorized(): DeliverFileError {
  return new DeliverFileError("NOT_AUTHORIZED", "当前工具调用没有有效授权", false);
}

function fileReadFailed(): DeliverFileError {
  return new DeliverFileError(
    "DELIVERY_FILE_READ_FAILED",
    "无法读取沙箱中的交付文件。请检查路径、文件大小和沙箱状态，再决定是否重新交付。",
    true,
  );
}

function fileTooLarge(): DeliverFileError {
  return new DeliverFileError(
    "DELIVERY_FILE_TOO_LARGE",
    "交付文件超过大小上限。请在符合用户要求的前提下压缩文件或分成多个文件后交付。",
    true,
  );
}
