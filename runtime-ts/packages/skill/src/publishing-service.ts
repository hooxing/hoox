import type { UserId } from "@hoox/domain";
import { digestCanonical } from "@hoox/domain";
import { isValidIdempotencyKey } from "@hoox/process-runtime";
import { SkillServiceError, skillInvariant } from "./errors.js";
import { isSkillPortBoundaryError } from "./port-errors.js";
import type {
  SkillNamespace,
  SkillPublicationAuthorizationPort,
  SkillPublicationCommandResult,
  SkillPublicationMetadata,
  SkillPublicationPage,
  SkillPublicationPort,
  SkillPublicationRole,
  SkillPublicationSubmission,
  SkillPublicationUploadFile,
} from "./publishing-contracts.js";
import { validateSkillPublicationPackage } from "./publishing-package.js";

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u;
const namespacePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/u;

export class SkillPublicationService {
  constructor(
    private readonly authorization: SkillPublicationAuthorizationPort,
    private readonly port: SkillPublicationPort,
  ) {}

  async publicationAccess(
    userId: UserId,
  ): Promise<{ readonly role: SkillPublicationRole; readonly namespaces: readonly string[] }> {
    const role = await this.requireRole(userId, ["publisher", "reviewer", "admin"]);
    return {
      role,
      namespaces: await callPort(() => this.authorization.listAccessibleNamespaces(userId)),
    };
  }

  async listNamespaces(userId: UserId): Promise<readonly SkillNamespace[]> {
    await this.requireRole(userId, ["admin"]);
    return callNamespacePort(() => this.port.listNamespaces(userId));
  }

  async createNamespace(userId: UserId, namespace: string): Promise<void> {
    await this.requireRole(userId, ["admin"]);
    skillInvariant(namespacePattern.test(namespace), "INVALID_REQUEST", "Skill 命名空间名称无效");
    return callNamespacePort(() => this.port.createNamespace(userId, namespace));
  }

  async grantNamespace(userId: UserId, namespace: string, publisherUserId: UserId): Promise<void> {
    await this.requireRole(userId, ["admin"]);
    skillInvariant(namespacePattern.test(namespace), "INVALID_REQUEST", "Skill 命名空间名称无效");
    skillInvariant(idPattern.test(publisherUserId), "INVALID_REQUEST", "发布者身份无效");
    return callNamespacePort(() => this.port.grantNamespace(userId, namespace, publisherUserId));
  }

  async revokeNamespace(userId: UserId, namespace: string, publisherUserId: UserId): Promise<void> {
    await this.requireRole(userId, ["admin"]);
    skillInvariant(namespacePattern.test(namespace), "INVALID_REQUEST", "Skill 命名空间名称无效");
    skillInvariant(idPattern.test(publisherUserId), "INVALID_REQUEST", "发布者身份无效");
    return callNamespacePort(() => this.port.revokeNamespace(userId, namespace, publisherUserId));
  }

  async list(input: {
    readonly userId: UserId;
    readonly limit?: number;
    readonly cursor?: string;
    readonly latestOnly?: boolean;
  }): Promise<SkillPublicationPage> {
    const role = await this.requireRole(input.userId, ["publisher", "reviewer", "admin"]);
    const limit = input.limit ?? 30;
    assertVersionToken(limit - 1, "发布列表页大小无效");
    skillInvariant(limit >= 1 && limit <= 100, "INVALID_REQUEST", "发布列表页大小无效");
    if (input.cursor !== undefined) assertIdentifier(input.cursor, "发布列表游标无效");
    skillInvariant(
      input.latestOnly === undefined || typeof input.latestOnly === "boolean",
      "INVALID_REQUEST",
      "Skill 列表模式无效",
    );
    const page = await callPort(() =>
      this.port.list({
        actorUserId: input.userId,
        limit,
        ...(input.cursor === undefined ? {} : { afterSubmissionId: input.cursor }),
        ...(input.latestOnly === undefined ? {} : { latestOnly: input.latestOnly }),
      }),
    );
    if (role !== "publisher") return page;
    const namespaces = new Set(
      await callPort(() => this.authorization.listAccessibleNamespaces(input.userId)),
    );
    const items = page.items.filter((item) =>
      namespaceFromCanonicalKey(item.canonicalKey, namespaces),
    );
    const lastVisible = items.at(-1);
    return Object.freeze({
      items,
      ...(lastVisible === undefined || page.nextSubmissionId === undefined
        ? {}
        : { nextSubmissionId: lastVisible.submissionId }),
    });
  }

  async get(userId: UserId, submissionId: string): Promise<SkillPublicationSubmission> {
    const role = await this.requireRole(userId, ["publisher", "reviewer", "admin"]);
    assertIdentifier(submissionId, "发布申请 ID 无效");
    const submission = await callPort(() => this.port.get({ actorUserId: userId, submissionId }));
    if (submission === undefined) throw new SkillServiceError("NOT_FOUND", "发布申请不存在");
    if (role === "publisher") await this.requireNamespace(userId, submission.canonicalKey);
    return submission;
  }

  async create(input: {
    readonly userId: UserId;
    readonly submissionId: string;
    readonly metadata: Omit<SkillPublicationMetadata, "version"> & { readonly version?: string };
    readonly files: readonly SkillPublicationUploadFile[];
    readonly idempotencyKey: string;
  }): Promise<SkillPublicationSubmission> {
    const role = await this.requireRole(input.userId, ["publisher", "admin"]);
    if (role !== "admin") await this.requireNamespace(input.userId, input.metadata.canonicalKey);
    assertIdentifier(input.submissionId, "发布申请 ID 无效");
    assertIdempotencyKey(input.idempotencyKey);
    const packageInput = validateSkillPublicationPackage({
      metadata: {
        ...input.metadata,
        // 自动版本绑定请求身份，网络重试和不同接入进程不会生成另一个不可变包。
        version:
          input.metadata.version ??
          `upload-${commandDigest("version", [input.userId, input.idempotencyKey]).slice(0, 32)}`,
      },
      files: input.files,
    });
    const result = await callPort(() =>
      this.port.create({
        actorUserId: input.userId,
        submissionId: input.submissionId,
        package: packageInput,
        idempotencyKey: input.idempotencyKey,
        // submissionId 由接入层生成，网络重试可能得到新值；幂等身份只绑定调用方请求的规范包。
        requestDigest: commandDigest("create", [packageInput.packageDigest]),
      }),
    );
    if (result.outcome === "created" || result.outcome === "replayed") {
      return result.submission;
    }
    if (result.outcome === "not_found") {
      throw new SkillServiceError("NOT_FOUND", "Skill 命名空间不存在");
    }
    throw new SkillServiceError("CONFLICT", "Skill 规范键或版本已存在");
  }

  async submit(input: TransitionRequest): Promise<SkillPublicationSubmission> {
    const role = await this.requireRole(input.userId, ["publisher", "admin"]);
    if (role !== "admin") await this.requireSubmissionNamespace(input.userId, input.submissionId);
    return this.transition(input, "submit", [], (request) => this.port.submit(request));
  }

  async review(
    input: TransitionRequest & {
      readonly decision: "approve" | "reject";
      readonly reason?: string;
    },
  ): Promise<SkillPublicationSubmission> {
    const role = await this.requireRole(input.userId, ["reviewer", "admin"]);
    if (input.decision === "reject") {
      assertReason(input.reason, "驳回必须填写原因");
    } else {
      skillInvariant(input.reason === undefined, "INVALID_REQUEST", "批准操作不能填写驳回原因");
    }
    if (role !== "admin") {
      const current = await this.get(input.userId, input.submissionId);
      skillInvariant(current.createdBy !== input.userId, "CONFLICT", "提交者不能审核自己的申请");
    }
    return this.transition(input, `review:${input.decision}`, [input.reason ?? null], (request) =>
      this.port.review({
        ...request,
        decision: input.decision,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      }),
    );
  }

  async publish(
    input: TransitionRequest & { readonly recommended: boolean },
  ): Promise<SkillPublicationSubmission> {
    const role = await this.requireRole(input.userId, ["publisher", "admin"]);
    if (role !== "admin") await this.requireSubmissionNamespace(input.userId, input.submissionId);
    return this.transition(input, "publish", [input.recommended], (request) =>
      this.port.publish({ ...request, recommended: input.recommended }),
    );
  }

  async revoke(
    input: TransitionRequest & { readonly reason?: string },
  ): Promise<SkillPublicationSubmission> {
    const role = await this.requireRole(input.userId, ["publisher", "admin"]);
    if (role !== "admin") await this.requireSubmissionNamespace(input.userId, input.submissionId);
    if (input.reason !== undefined) assertReason(input.reason, "下架原因无效");
    return this.transition(input, "revoke", [input.reason ?? null], (request) =>
      this.port.revoke({
        ...request,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      }),
    );
  }

  private async transition(
    input: TransitionRequest,
    operation: string,
    digestFields: readonly (string | boolean | null)[],
    execute: (
      request: Parameters<SkillPublicationPort["submit"]>[0],
    ) => Promise<SkillPublicationCommandResult>,
  ): Promise<SkillPublicationSubmission> {
    assertIdentifier(input.submissionId, "发布申请 ID 无效");
    assertVersionToken(input.expectedVersionToken, "发布申请版本令牌无效");
    assertIdempotencyKey(input.idempotencyKey);
    const result = await callPort(() =>
      execute({
        actorUserId: input.userId,
        submissionId: input.submissionId,
        expectedVersionToken: input.expectedVersionToken,
        idempotencyKey: input.idempotencyKey,
        requestDigest: commandDigest(operation, [
          input.submissionId,
          input.expectedVersionToken,
          ...digestFields,
        ]),
      }),
    );
    if (result.outcome === "updated" || result.outcome === "replayed") return result.submission;
    if (result.outcome === "not_found") {
      throw new SkillServiceError("NOT_FOUND", "发布申请不存在");
    }
    throw new SkillServiceError("CONFLICT", "发布申请状态已经变化");
  }

  private async requireRole(
    userId: UserId,
    allowed: readonly SkillPublicationRole[],
  ): Promise<SkillPublicationRole> {
    skillInvariant(idPattern.test(userId), "INVALID_REQUEST", "管理员身份无效");
    const role = await callPort(() => this.authorization.resolveRole(userId));
    if (role === undefined || !allowed.includes(role)) {
      // 管理端对无权限主体隐藏能力是否存在，避免把平台运营身份变成可枚举信息。
      throw new SkillServiceError("NOT_FOUND", "管理员发布能力不存在");
    }
    return role;
  }

  private async requireSubmissionNamespace(userId: UserId, submissionId: string): Promise<void> {
    const submission = await this.get(userId, submissionId);
    await this.requireNamespace(userId, submission.canonicalKey);
  }

  private async requireNamespace(userId: UserId, canonicalKey: string): Promise<void> {
    const separator = canonicalKey.indexOf(".");
    const namespace = separator < 1 ? "" : canonicalKey.slice(0, separator);
    if (
      !namespacePattern.test(namespace) ||
      !(await callPort(() => this.authorization.hasNamespaceAccess(userId, namespace)))
    ) {
      throw new SkillServiceError("NOT_FOUND", "Skill 命名空间不存在");
    }
  }
}

interface TransitionRequest {
  readonly userId: UserId;
  readonly submissionId: string;
  readonly expectedVersionToken: number;
  readonly idempotencyKey: string;
}

function assertIdentifier(value: string, message: string): void {
  skillInvariant(idPattern.test(value), "INVALID_REQUEST", message);
}

function assertVersionToken(value: number, message: string): void {
  skillInvariant(Number.isSafeInteger(value) && value >= 0, "INVALID_REQUEST", message);
}

function assertIdempotencyKey(value: string): void {
  skillInvariant(isValidIdempotencyKey(value), "INVALID_REQUEST", "幂等键无效");
}

function assertReason(value: string | undefined, message: string): asserts value is string {
  skillInvariant(
    value !== undefined &&
      value.trim() === value &&
      value.length >= 1 &&
      Buffer.byteLength(value, "utf8") <= 2_000 &&
      !hasControl(value),
    "INVALID_REQUEST",
    message,
  );
}

function hasControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const point = character.codePointAt(0);
    return point !== undefined && (point <= 31 || point === 127);
  });
}

function commandDigest(
  operation: string,
  fields: readonly (string | number | boolean | null)[],
): string {
  return digestCanonical([operation, ...fields]);
}

function namespaceFromCanonicalKey(canonicalKey: string, namespaces: ReadonlySet<string>): boolean {
  const separator = canonicalKey.indexOf(".");
  return separator > 0 && namespaces.has(canonicalKey.slice(0, separator));
}

async function callPort<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isSkillPortBoundaryError(error)) throw error;
    throw new SkillServiceError("DEPENDENCY_UNAVAILABLE", "管理员 Skill 发布服务暂时不可用");
  }
}

async function callNamespacePort<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isSkillPortBoundaryError(error)) throw error;
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { readonly code?: unknown }).code)
        : "";
    if (code === "CONFLICT")
      throw new SkillServiceError("CONFLICT", "Skill 命名空间或授权状态已变化");
    if (code === "CONSTRAINT_VIOLATION")
      throw new SkillServiceError("NOT_FOUND", "Skill 命名空间或发布者不存在");
    throw new SkillServiceError("DEPENDENCY_UNAVAILABLE", "Skill 命名空间管理服务暂时不可用");
  }
}
