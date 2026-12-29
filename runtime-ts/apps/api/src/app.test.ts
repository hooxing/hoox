import { createConnection } from "node:net";
import { Readable } from "node:stream";
import {
  archiveThread,
  createPersonalTenant,
  createUser,
  type IsoTimestamp,
  isoTimestamp,
  type MembershipRole,
  membershipId,
  type Run,
  rehydrateMembership,
  rehydrateTenant,
  renameThread,
  resourceId,
  resourceVersionId,
  runId,
  type Tenant,
  type Thread,
  tenantId,
  threadId,
  transitionRun,
  type User,
  userId,
  type Workspace,
  workspaceId,
} from "@hoox/domain";
import { createApiKeyToken } from "@hoox/identity";
import { type BlobStore, BlobStoreError, sha256Hex } from "@hoox/persistence/blob";
import {
  type ArchiveThreadCommandPort,
  type CoreRepositories,
  createApiPersistenceRuntime,
  PersistenceError,
  type RenamePersonalThreadCommandPort,
  type RunExperienceReadPort,
  type TenantBundle,
  type TenantScope,
  type ThreadInputReceiptView,
  type ThreadInputRoutingPort,
  type ThreadListPage,
  TransactionCommitUnknownError,
  UserAppFeatureDisabledError,
  type Versioned,
  withTenantTransaction,
} from "@hoox/persistence/postgres";
import type { ModelWireTraceBody, ModelWireTraceReadPort } from "@hoox/persistence/thread";
import { DEFAULT_BRANDING, MAX_RESOURCE_UPLOAD_BYTES } from "@hoox/protocol";
import {
  type HistoryFileLibraryFile,
  HistoryFileLibraryService,
  ResourceServiceError,
} from "@hoox/resource";
import { type SkillCenterPort, SkillCenterService, type SkillInstallation } from "@hoox/skill";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { type ApiDependencies, createApiApp } from "./app.js";
import { createApiCreateCapability } from "./capabilities.js";
import { createThreadCursorCodec } from "./cursor.js";
import type {
  AuthPrincipal,
  EnqueueOutboxPort,
  IdempotentCommand,
  IdempotentCreateResult,
  ThreadCreationPort,
} from "./ports.js";

class AsyncBarrier {
  private arrived = 0;
  private release!: () => void;
  private readonly promise = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  constructor(private readonly parties: number) {}

  async wait(): Promise<void> {
    this.arrived += 1;
    if (this.arrived === this.parties) this.release();
    await this.promise;
  }
}

class AsyncMutex {
  private tail = Promise.resolve();

  async run<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

const baseTime = isoTimestamp("2099-07-26T08:00:00.000Z");
const alternateExperienceRunId = runId("run_2");
const experienceArtifact = {
  id: "artifact_1",
  tenantId: tenantId("tenant_owner_a"),
  runId: runId("run_1"),
  threadId: threadId("thread_1"),
  resourceVersionId: "resource_version_1",
  resourceId: "resource_original",
  name: "交付说明.txt",
  mediaType: "text/plain",
  sizeBytes: 42,
  createdAt: baseTime,
  updatedAt: baseTime,
  authorizationRevision: "false:2099-07-26T08:00:00.000Z:2099-07-26T08:00:00.000Z",
  blob: {
    kind: "stable" as const,
    tenantId: tenantId("tenant_owner_a"),
    purpose: "resource" as const,
    sha256: "a".repeat(64),
    size: 42,
    mediaType: "text/plain",
    incarnationId: "00000000-0000-4000-8000-000000000001",
    physicalObjectKey:
      "agent-runtime/stable/tenant_owner_a/resource/sha256/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/incarnations/00000000-0000-4000-8000-000000000001",
  },
};

const artifactConfirmationDrifts = [
  "authorizationRevision",
  "tenantId",
  "threadId",
  "runId",
  "artifactId",
  "resourceVersionId",
  "mediaType",
  "sizeBytes",
  "blobTenantId",
  "blobPurpose",
  "blobSha256",
  "blobSize",
  "blobMediaType",
  "blobIncarnationId",
  "physicalObjectKey",
] as const;
type ArtifactConfirmationDrift = (typeof artifactConfirmationDrifts)[number];

function key(scope: TenantScope, id: string): string {
  return `${scope.tenantId}:${id}`;
}

class FakeApiState
  implements
    ThreadCreationPort,
    EnqueueOutboxPort,
    ArchiveThreadCommandPort,
    RenamePersonalThreadCommandPort,
    ThreadInputRoutingPort
{
  readonly tenants = new Map<string, TenantBundle>();
  readonly principals = new Map<string, AuthPrincipal>();
  readonly threads = new Map<string, Versioned<Thread>>();
  readonly runs = new Map<string, Versioned<Run>>();
  readonly workspaces = new Map<string, Workspace>();
  readonly idempotency = new Map<
    string,
    { readonly hash: string; readonly entity: Thread | Run }
  >();
  enqueueParentInactive = false;
  readonly revokedScopes = new Set<string>();
  readonly roleOverrides = new Map<string, MembershipRole>();
  readonly idempotencyFirstObservations: boolean[] = [];
  readonly idempotencyOutcomes: ("created" | "replayed")[] = [];
  readonly inputReceipts = new Map<
    string,
    { readonly hash: string; readonly receipt: ThreadInputReceiptView; readonly run?: Run }
  >();
  readonly submittedInputTexts: string[] = [];
  readonly submittedRunSkillInvocations: Array<
    { readonly invocationName: string; readonly args: string } | undefined
  > = [];
  readonly createdRunOrigins: Array<"normal" | "api" | undefined> = [];
  idempotencyBarrier: AsyncBarrier | undefined;
  beforeThreadCreate: (() => Promise<void> | void) | undefined;
  beforeRunCreate: (() => Promise<void> | void) | undefined;
  rejectSkillUnavailable = false;
  beforeArchive: (() => Promise<void> | void) | undefined;
  beforeRename: (() => Promise<void> | void) | undefined;
  private readonly mutex = new AsyncMutex();

  readonly repositories: CoreRepositories = {
    tenants: {
      createPersonal: async () => ({ outcome: "conflict" }),
      get: async (scope) => this.tenants.get(key(scope, scope.userId)),
    },
    threads: {
      create: async () => ({ outcome: "conflict" }),
      get: async (scope, id) => this.threads.get(key(scope, id)),
      list: async (scope, input): Promise<ThreadListPage> => {
        const ordered = [...this.threads.entries()]
          .filter(([storedKey]) => storedKey.startsWith(`${scope.tenantId}:`))
          .map(([, value]) => value)
          .sort((left, right) => {
            const byTime = right.entity.updatedAt.localeCompare(left.entity.updatedAt);
            return byTime === 0 ? right.entity.id.localeCompare(left.entity.id) : byTime;
          });
        const start =
          input.cursor === undefined
            ? 0
            : (() => {
                const cursor = input.cursor;
                return ordered.findIndex(
                  ({ entity }) =>
                    entity.updatedAt < cursor.updatedAt ||
                    (entity.updatedAt === cursor.updatedAt && entity.id < cursor.id),
                );
              })();
        const actualStart = start < 0 ? ordered.length : start;
        const items = ordered.slice(actualStart, actualStart + input.limit).map((item) => {
          const hasActiveRun = [...this.runs.values()].some(
            ({ entity }) =>
              entity.tenantId === scope.tenantId &&
              entity.threadId === item.entity.id &&
              (entity.status === "queued" || entity.status === "running"),
          );
          return hasActiveRun ? { ...item, hasActiveRun: true } : item;
        });
        const last = items.at(-1)?.entity;
        return {
          items,
          ...(last === undefined || actualStart + input.limit >= ordered.length
            ? {}
            : { nextCursor: { updatedAt: last.updatedAt, id: last.id } }),
        };
      },
      update: async (scope, entity, expectedVersion) => {
        const storedKey = key(scope, entity.id);
        const current = this.threads.get(storedKey);
        if (current === undefined) return { outcome: "not_found" };
        if (current.version !== expectedVersion) return { outcome: "conflict" };
        const version = current.version + 1n;
        this.threads.set(storedKey, { entity, version });
        return { outcome: "updated", version };
      },
    },
    runs: {
      create: async () => ({ outcome: "conflict" }),
      get: async (scope, id) => this.runs.get(key(scope, id)),
      listByThread: async (scope, threadId, input) =>
        [...this.runs.entries()]
          .filter(
            ([storedKey, value]) =>
              storedKey.startsWith(`${scope.tenantId}:`) && value.entity.threadId === threadId,
          )
          .map(([, value]) => value)
          .sort((left, right) => {
            const byUpdated = right.entity.updatedAt.localeCompare(left.entity.updatedAt);
            if (byUpdated !== 0) return byUpdated;
            const byCreated = right.entity.createdAt.localeCompare(left.entity.createdAt);
            return byCreated === 0 ? right.entity.id.localeCompare(left.entity.id) : byCreated;
          })
          .slice(0, input.limit),
      update: async (scope, entity, expectedVersion) => {
        const storedKey = key(scope, entity.id);
        const current = this.runs.get(storedKey);
        if (current === undefined) return { outcome: "not_found" };
        if (current.version !== expectedVersion) return { outcome: "conflict" };
        const version = current.version + 1n;
        this.runs.set(storedKey, { entity, version });
        return { outcome: "updated", version };
      },
    },
    workspaces: {
      create: async () => ({ outcome: "conflict" }),
      getById: async (scope, id) => this.workspaces.get(key(scope, id)),
      getByThread: async (scope, id) =>
        [...this.workspaces.entries()].find(
          ([storedKey, workspace]) =>
            storedKey.startsWith(`${scope.tenantId}:`) && workspace.threadId === id,
        )?.[1],
      compareAndSetLease: async () => ({ outcome: "lease_lost" }),
      commitRevision: async () => ({ outcome: "lease_lost" }),
    },
  };

  register(token: string, bundle: TenantBundle): void {
    const scope = { tenantId: bundle.tenant.id, userId: bundle.user.id };
    this.principals.set(token, scope);
    this.tenants.set(key(scope, scope.userId), bundle);
  }

  revokeCommands(scope: TenantScope): void {
    this.revokedScopes.add(key(scope, scope.userId));
  }

  revokeMembership(scope: TenantScope): void {
    // 模拟 PG Membership/RLS 在认证后再次读取时发现 inactive/revoked 的结果。
    this.tenants.delete(key(scope, scope.userId));
  }

  overrideRole(scope: TenantScope, role: MembershipRole): void {
    this.roleOverrides.set(key(scope, scope.userId), role);
  }

  private activeRole(scope: TenantScope): MembershipRole | undefined {
    const scopeKey = key(scope, scope.userId);
    if (this.revokedScopes.has(scopeKey)) return undefined;
    const membership = this.tenants.get(scopeKey)?.membership;
    if (membership?.status !== "active") return undefined;
    return this.roleOverrides.get(scopeKey) ?? membership.role;
  }

  async createThread(input: {
    readonly scope: TenantScope;
    readonly thread: Thread;
    readonly workspace: Workspace;
    readonly idempotency: IdempotentCommand;
  }): Promise<IdempotentCreateResult<Thread>> {
    await this.beforeThreadCreate?.();
    return this.idempotent(input.scope, "thread", input.idempotency, input.thread, () => {
      this.threads.set(key(input.scope, input.thread.id), { entity: input.thread, version: 0n });
      this.workspaces.set(key(input.scope, input.workspace.id), input.workspace);
    });
  }

  async createQueuedRun(input: {
    readonly scope: TenantScope;
    readonly run: Run;
    readonly thread: Thread;
    readonly origin?: "normal" | "api";
    readonly inputText: string;
    readonly skillInvocation?: { readonly invocationName: string; readonly args: string };
    readonly idempotency: IdempotentCommand;
  }): Promise<IdempotentCreateResult<Run> | { readonly outcome: "skill_not_available" }> {
    await this.beforeRunCreate?.();
    this.createdRunOrigins.push(input.origin);
    this.submittedRunSkillInvocations.push(input.skillInvocation);
    if (this.rejectSkillUnavailable) return { outcome: "skill_not_available" };
    return this.idempotent(input.scope, "run", input.idempotency, input.run, () => {
      this.runs.set(key(input.scope, input.run.id), { entity: input.run, version: 0n });
    });
  }

  async replayQueuedRun(input: {
    readonly scope: TenantScope;
    readonly thread: Thread;
    readonly idempotency: IdempotentCommand;
  }): Promise<IdempotentCreateResult<Run> | { readonly outcome: "not_found" }> {
    const commandKey = `${input.scope.tenantId}:${input.scope.userId}:run:${input.idempotency.key}`;
    const existing = this.idempotency.get(commandKey);
    if (existing === undefined) return { outcome: "not_found" };
    if (existing.hash !== input.idempotency.requestHash) return { outcome: "key_conflict" };
    return { outcome: "replayed", entity: existing.entity as Run };
  }

  async submit(
    input: Parameters<ThreadInputRoutingPort["submit"]>[0],
  ): ReturnType<ThreadInputRoutingPort["submit"]> {
    if (this.activeRole(input.scope) === undefined) return { outcome: "not_authorized" };
    if (this.rejectSkillUnavailable) return { outcome: "skill_not_available" };
    const commandKey = `${input.scope.tenantId}:${input.thread.id}:${input.idempotency.key}`;
    const replay = this.inputReceipts.get(commandKey);
    if (replay !== undefined) {
      return replay.hash === input.idempotency.requestHash
        ? {
            outcome: "replayed",
            receipt: replay.receipt,
            ...(replay.run === undefined ? {} : { queuedRun: replay.run }),
          }
        : { outcome: "key_conflict" };
    }
    const queued = input.mode === "follow_up";
    this.submittedInputTexts.push(input.inputText);
    const receipt: ThreadInputReceiptView = {
      receiptId: `input-${this.inputReceipts.size + 1}`,
      inputSequence: this.inputReceipts.size + 1,
      requestedMode: input.mode,
      disposition: queued ? "queued" : "pending_steer",
      ...(queued
        ? { queuedRunId: input.fallbackRun.id, queueSequence: this.inputReceipts.size + 1 }
        : {
            targetRunId: input.expectedRunId ?? "run_1",
            targetTurnId: input.expectedTurnId ?? "turn-1",
          }),
      createdAt: baseTime,
      updatedAt: baseTime,
      events: [
        {
          sequence: 1,
          kind: "accepted",
          disposition: queued ? "queued" : "pending_steer",
          createdAt: baseTime,
        },
      ],
    };
    if (queued) {
      this.runs.set(key(input.scope, input.fallbackRun.id), {
        entity: input.fallbackRun,
        version: 0n,
      });
    }
    this.inputReceipts.set(commandKey, {
      hash: input.idempotency.requestHash,
      receipt,
      ...(queued ? { run: input.fallbackRun } : {}),
    });
    return {
      outcome: "accepted",
      receipt,
      ...(queued ? { queuedRun: input.fallbackRun } : {}),
    };
  }

  async get(
    input: Parameters<ThreadInputRoutingPort["get"]>[0],
  ): ReturnType<ThreadInputRoutingPort["get"]> {
    if (this.activeRole(input.scope) === undefined) return undefined;
    return [...this.inputReceipts.values()].find(
      ({ receipt }) => receipt.receiptId === input.receiptId,
    )?.receipt;
  }

  async renamePersonalThread(
    input: Parameters<RenamePersonalThreadCommandPort["renamePersonalThread"]>[0],
  ): ReturnType<RenamePersonalThreadCommandPort["renamePersonalThread"]> {
    await this.beforeRename?.();
    return this.mutex.run(() => {
      const bundle = this.tenants.get(key(input.scope, input.scope.userId));
      if (bundle?.tenant.kind !== "personal" || this.activeRole(input.scope) !== "owner") {
        return { outcome: "not_authorized" };
      }
      const storedKey = key(input.scope, input.threadId);
      const current = this.threads.get(storedKey);
      if (current === undefined || current.entity.status !== "active") {
        return { outcome: "not_found" };
      }
      const entity = renameThread(
        current.entity,
        input.title,
        isoTimestamp(new Date(Date.parse(current.entity.updatedAt) + 1_000).toISOString()),
      );
      this.threads.set(storedKey, { entity, version: current.version + 1n });
      return { outcome: "renamed", entity };
    });
  }

  async archiveThread(
    input: Parameters<ArchiveThreadCommandPort["archiveThread"]>[0],
  ): ReturnType<ArchiveThreadCommandPort["archiveThread"]> {
    await this.beforeArchive?.();
    return this.mutex.run(() => {
      const role = this.activeRole(input.scope);
      if (role !== "owner" && role !== "admin") return { outcome: "not_authorized" };
      const storedKey = key(input.scope, input.threadId);
      const current = this.threads.get(storedKey);
      if (current === undefined) return { outcome: "not_found" };
      if (current.entity.status === "archived") {
        return { outcome: "already_archived", entity: current.entity };
      }
      const entity = archiveThread(
        current.entity,
        isoTimestamp(new Date(Date.parse(current.entity.updatedAt) + 1_000).toISOString()),
      );
      this.threads.set(storedKey, { entity, version: current.version + 1n });
      return { outcome: "archived", entity };
    });
  }

  private async idempotent<T extends Thread | Run>(
    scope: TenantScope,
    operation: string,
    command: IdempotentCommand,
    entity: T,
    commit: () => void,
  ): Promise<IdempotentCreateResult<T>> {
    const commandKey = `${scope.tenantId}:${scope.userId}:${operation}:${command.key}`;
    this.idempotencyFirstObservations.push(this.idempotency.has(commandKey));
    await this.idempotencyBarrier?.wait();
    return this.mutex.run(() => {
      if (this.activeRole(scope) === undefined) return { outcome: "not_authorized" };
      if (operation === "run") {
        if (this.enqueueParentInactive) return { outcome: "parent_inactive" };
        const run = entity as Run;
        const parent = this.threads.get(key(scope, run.threadId));
        if (parent?.entity.status !== "active") return { outcome: "parent_inactive" };
      }
      const existing = this.idempotency.get(commandKey);
      if (existing !== undefined) {
        if (existing.hash !== command.requestHash) return { outcome: "key_conflict" };
        this.idempotencyOutcomes.push("replayed");
        return { outcome: "replayed", entity: existing.entity as T };
      }
      commit();
      this.idempotency.set(commandKey, { hash: command.requestHash, entity });
      this.idempotencyOutcomes.push("created");
      return { outcome: "created", entity };
    });
  }
}

class FakeClock {
  private second = 0;

  now(): IsoTimestamp {
    const value = `2099-07-26T08:00:${this.second.toString().padStart(2, "0")}.000Z`;
    this.second += 1;
    return isoTimestamp(value);
  }
}

function personalBundle(suffix: string): TenantBundle {
  const user = createUser(userId(`user_${suffix}`), baseTime);
  const personal = createPersonalTenant({
    id: tenantId(`tenant_${suffix}`),
    ownerMembershipId: membershipId(`membership_${suffix}`),
    owner: user,
    createdAt: baseTime,
  });
  return { user, tenant: personal.tenant, membership: personal.ownerMembership };
}

function teamBundle(input: {
  readonly suffix: string;
  readonly tenant: Tenant;
  readonly user: User;
  readonly role: MembershipRole;
}): TenantBundle {
  return {
    user: input.user,
    tenant: input.tenant,
    membership: rehydrateMembership(
      {
        id: membershipId(`membership_${input.suffix}`),
        tenantId: input.tenant.id,
        userId: input.user.id,
        role: input.role,
        status: "active",
        createdAt: baseTime,
      },
      input.tenant,
      input.user,
    ),
  };
}

async function sendRepeatedAuthorization(
  app: FastifyInstance,
  path: string,
  method: "GET" | "POST" = "GET",
  body?: string,
) {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = new URL(address);
  try {
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(Number(port), "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        const contentHeaders =
          body === undefined
            ? ""
            : `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n`;
        socket.write(
          `${method} ${path} HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            "Authorization: Bearer admin\r\n" +
            "Authorization: Bearer admin\r\n" +
            "Idempotency-Key: socket-contract-key-0001\r\n" +
            contentHeaders +
            "Connection: close\r\n\r\n" +
            (body ?? ""),
        );
      });
      socket.on("data", (chunk: string) => (response += chunk));
      socket.on("end", () => resolve(response));
      socket.on("error", reject);
      socket.setTimeout(5000, () => socket.destroy(new Error("HTTP socket timeout")));
    });
    const [statusLine, ...rest] = rawResponse.split("\r\n");
    const statusCode = Number(statusLine?.split(" ")[1] ?? 0);
    const rawBody = rest.join("\r\n").split("\r\n\r\n").slice(1).join("\r\n\r\n");
    return { statusCode, body: rawBody };
  } finally {
    await app.close();
  }
}
type SharedApiEntry = {
  readonly dependencies: ApiDependencies;
  readonly state: FakeApiState;
};

type ApiDependencySlot = {
  current: SharedApiEntry | undefined;
  inFlight: number;
};

const sharedApiApps = new Map<
  string,
  { readonly app: FastifyInstance; readonly slot: ApiDependencySlot }
>();

afterAll(async () => {
  const entries = [...sharedApiApps.values()];
  sharedApiApps.clear();
  await Promise.all(entries.map((entry) => entry.app.close()));
});

function readApiSlot(slot: ApiDependencySlot): SharedApiEntry {
  if (slot.current === undefined) {
    throw new Error("共享 API 测试实例在活跃 inject 之外访问了依赖");
  }
  return slot.current;
}

function isDelegatableObject(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  if (
    Array.isArray(value) ||
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof URL ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Error
  ) {
    return false;
  }
  return typeof (value as { then?: unknown }).then !== "function";
}

function delegateApiObject<T extends object>(read: () => T): T {
  const childCache = new Map<PropertyKey, unknown>();
  const proxy: T = new Proxy({} as T, {
    get(_target, property) {
      const current = read();
      const value = Reflect.get(current, property, current);
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          const latest = read();
          const method = Reflect.get(latest, property, latest);
          if (typeof method !== "function") {
            throw new TypeError(`共享 API 测试依赖缺少方法：${String(property)}`);
          }
          return Reflect.apply(method, latest, args);
        };
      }
      if (property !== "then" && isDelegatableObject(value)) {
        let nested = childCache.get(property);
        if (nested === undefined) {
          nested = delegateApiObject(() => Reflect.get(read(), property) as object);
          childCache.set(property, nested);
        }
        return nested;
      }
      return value;
    },
    has(_target, property) {
      return Reflect.has(read(), property);
    },
    ownKeys() {
      return Reflect.ownKeys(read());
    },
    getOwnPropertyDescriptor(_target, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(read(), property);
      if (descriptor === undefined) return undefined;
      return {
        ...descriptor,
        configurable: true,
        value: Reflect.get(proxy, property),
      };
    },
  });
  return proxy;
}

function apiShapeKey(dependencies: ApiDependencies): string {
  const entries = Object.entries(dependencies)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        return `${key}=${JSON.stringify(value)}`;
      }
      if (key === "resourceFilesystem" && value !== null && typeof value === "object") {
        const subKeys = Object.entries(value)
          .filter(([, subValue]) => subValue !== undefined)
          .map(([subKey]) => subKey)
          .sort();
        return `${key}:{${subKeys.join(",")}}`;
      }
      return key;
    });
  return entries.join("|");
}

function buildProxiedApiDependencies(
  initial: ApiDependencies,
  slot: ApiDependencySlot,
): ApiDependencies {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(initial)) {
    if (value === undefined) continue;
    if (key === "createCapability") {
      // createApiApp 校验品牌 WeakSet，因此用真实工厂包装动态委托的 state。
      const delegatedState = delegateApiObject(() => readApiSlot(slot).state);
      result[key] = createApiCreateCapability({
        threadCreation: delegatedState,
        enqueueOutbox: delegatedState,
        threadInputs: delegatedState,
      });
    } else if (typeof value === "function") {
      result[key] = (...args: unknown[]) => {
        const current = Reflect.get(readApiSlot(slot).dependencies, key);
        if (typeof current !== "function") {
          throw new TypeError(`共享 API 测试依赖缺少函数：${key}`);
        }
        return Reflect.apply(current, undefined, args);
      };
    } else if (isDelegatableObject(value)) {
      result[key] = delegateApiObject(
        () => Reflect.get(readApiSlot(slot).dependencies, key) as object,
      );
    } else {
      result[key] = value;
    }
  }
  return result as unknown as ApiDependencies;
}

function acquireSharedApiApp(entry: SharedApiEntry): FastifyInstance {
  // teamInvitations 路由内部持有按窗口限流的闭包状态，不进入共享池。
  if (
    entry.dependencies.teamInvitations !== undefined ||
    entry.dependencies.teamEmailInvitations !== undefined
  ) {
    return createApiApp(entry.dependencies, { logger: false });
  }
  const key = apiShapeKey(entry.dependencies);
  const ensure = () => {
    let cached = sharedApiApps.get(key);
    if (cached === undefined) {
      const slot: ApiDependencySlot = { current: entry, inFlight: 0 };
      try {
        const app = createApiApp(buildProxiedApiDependencies(entry.dependencies, slot), {
          logger: false,
        });
        cached = { app, slot };
        sharedApiApps.set(key, cached);
      } finally {
        slot.current = undefined;
      }
    }
    return cached;
  };
  return new Proxy({} as FastifyInstance, {
    get(_target, property) {
      if (property === "inject") {
        return async (options: InjectOptions | string) => {
          const { app, slot } = ensure();
          if (slot.inFlight > 0 && slot.current !== entry) {
            throw new Error(
              "不能在共享 API 测试实例上并发注入两份不同 fixture，请传入 isolated: true",
            );
          }
          slot.current = entry;
          slot.inFlight += 1;
          try {
            return await app.inject(options);
          } finally {
            slot.inFlight -= 1;
            if (slot.inFlight === 0) slot.current = undefined;
          }
        };
      }
      if (property === "close") {
        return async () => {
          const cached = sharedApiApps.get(key);
          if (cached !== undefined && cached.slot.inFlight === 0 && cached.slot.current === entry) {
            cached.slot.current = undefined;
          }
        };
      }
      if (property === "listen" || property === "addHook") {
        return () => {
          throw new Error(`共享 API 测试实例不支持 ${String(property)}，请传入 isolated: true`);
        };
      }
      const { app } = ensure();
      const value = Reflect.get(app, property, app);
      return typeof value === "function" ? value.bind(app) : value;
    },
  });
}

function fixture(
  options: {
    readonly isolated?: boolean;
    readonly enableCreate?: boolean;
    readonly enableExperience?: boolean;
    readonly includeArtifact?: boolean;
    readonly confirmationDrift?: ArtifactConfirmationDrift;
    readonly artifactMediaType?: string;
    readonly artifactName?: string;
    readonly artifactSizeBytes?: number;
    readonly blobBytes?: Uint8Array;
    readonly blobFailure?: BlobStoreError;
    readonly productionPrincipalOnly?: boolean;
    readonly enableModelWireTrace?: boolean;
    readonly modelWireTraceBytes?: Uint8Array;
    readonly modelWireTraceReturnedBytes?: Uint8Array;
    readonly modelWireTraceBody?: ModelWireTraceBody;
    readonly modelWireTraceConfirmationBody?: ModelWireTraceBody;
    readonly modelWireTraceConfirmationMissing?: boolean;
    readonly modelWireTraceBlobFailure?: BlobStoreError;
    readonly modelWireTraceListFailure?: Error | (() => Promise<never>);
    readonly modelWireTracePaginated?: boolean;
    readonly enableThreadContext?: boolean;
    readonly threadContext?: ApiDependencies["threadContext"];
    readonly threadContextUserText?: string;
    readonly threadContextHasClientToolHistory?: boolean;
    readonly enableThreadContinuity?: boolean;
    readonly resourceAttachments?: ApiDependencies["resourceAttachments"];
    readonly resourceUploads?: ApiDependencies["resourceUploads"];
    readonly resourceFilesystem?: ApiDependencies["resourceFilesystem"];
    readonly skillCenter?: ApiDependencies["skillCenter"];
    readonly historyFiles?: ApiDependencies["historyFiles"];
    readonly historyBlobs?: BlobStore;
    readonly teamCollaboration?: ApiDependencies["teamCollaboration"];
    readonly personalizations?: ApiDependencies["personalizations"];
    readonly threadForks?: ApiDependencies["threadForks"];
    readonly localAccounts?: ApiDependencies["localAccounts"];
    readonly clientToolResults?: ApiDependencies["clientToolResults"];
    readonly runFeedback?: ApiDependencies["runFeedback"];
    readonly apiKeys?: ApiDependencies["apiKeys"];
    readonly installation?: ApiDependencies["installation"];
    readonly demoAdminUserId?: string;
    readonly agentDefinitions?: ApiDependencies["agentDefinitions"];
    readonly publicUserApp?: ApiDependencies["publicUserApp"];
    readonly readUserAppFeaturePolicy?: ApiDependencies["readUserAppFeaturePolicy"];
    readonly playground?: ApiDependencies["playground"];
    readonly evaluationCommand?: ApiDependencies["evaluationCommand"];
    readonly evaluationAttachmentCommand?: ApiDependencies["evaluationAttachmentCommand"];
    readonly scheduledTasks?: ApiDependencies["scheduledTasks"];
    readonly teamRuntimeAccess?: ApiDependencies["teamRuntimeAccess"];
  } = {},
) {
  const state = new FakeApiState();
  const ownerA = personalBundle("owner_a");
  const ownerB = personalBundle("owner_b");
  state.register("Bearer token-a", ownerA);
  state.register("Bearer token-b", ownerB);
  let threadSequence = 0;
  let runSequence = 0;
  let workspaceSequence = 0;
  let artifactReadCount = 0;
  let modelWireTraceReadCount = 0;
  let modelWireTraceBlobReadCount = 0;
  const artifactSizeBytes = options.artifactSizeBytes ?? experienceArtifact.sizeBytes;
  const blobBytes = options.blobBytes ?? new Uint8Array(artifactSizeBytes);
  const presignInputs: unknown[] = [];
  const configuredArtifact = {
    ...experienceArtifact,
    name: options.artifactName ?? experienceArtifact.name,
    sizeBytes: artifactSizeBytes,
    mediaType: options.artifactMediaType ?? experienceArtifact.mediaType,
    blob: {
      ...experienceArtifact.blob,
      size: artifactSizeBytes,
      mediaType: options.artifactMediaType ?? experienceArtifact.blob.mediaType,
    },
  };
  const modelWireTraceBytes =
    options.modelWireTraceBytes ??
    new TextEncoder().encode('data: {"choices":[{"delta":{"content":"原始\\r\\n字节"}}]}\r\n\r\n');
  const modelWireTraceSha256 = sha256Hex(modelWireTraceBytes);
  const defaultModelWireTraceBody: ModelWireTraceBody = Object.freeze({
    metadata: Object.freeze({
      attemptId: "attempt_1",
      modelTurn: 1,
      transportAttempt: 0,
      part: "response",
      captureStatus: "complete",
      persistenceStatus: "stored",
      httpStatus: 200,
      sha256: modelWireTraceSha256,
      size: modelWireTraceBytes.byteLength,
      bodyAvailable: true,
      createdAt: baseTime,
      expiresAt: "2099-08-02T08:00:00.000Z",
    }),
    blob: Object.freeze({
      kind: "stable",
      tenantId: "tenant_owner_a",
      purpose: "trace",
      sha256: modelWireTraceSha256,
      size: modelWireTraceBytes.byteLength,
      mediaType: "text/plain; charset=utf-8",
      incarnationId: "00000000-0000-4000-8000-000000000009",
      physicalObjectKey: `agent-worker/stable/tenant_owner_a/trace/sha256/${modelWireTraceSha256}/incarnations/00000000-0000-4000-8000-000000000009`,
    }),
  });
  const configuredModelWireTraceBody = options.modelWireTraceBody ?? defaultModelWireTraceBody;
  const clock = new FakeClock();
  const dependencies: ApiDependencies = {
    auth: {
      resolve: async ({ authorization }) => {
        const principal =
          authorization === undefined ? undefined : state.principals.get(authorization);
        return principal === undefined || options.productionPrincipalOnly !== true
          ? principal
          : Object.freeze({ userId: principal.userId });
      },
    },
    ...(options.localAccounts === undefined ? {} : { localAccounts: options.localAccounts }),
    ...(options.clientToolResults ? { clientToolResults: options.clientToolResults } : {}),
    ...(options.runFeedback === undefined ? {} : { runFeedback: options.runFeedback }),
    ...(options.apiKeys === undefined ? {} : { apiKeys: options.apiKeys }),
    ...(options.installation === undefined ? {} : { installation: options.installation }),
    ...(options.demoAdminUserId === undefined ? {} : { demoAdminUserId: options.demoAdminUserId }),
    repositories: state.repositories,
    ...(options.evaluationCommand ? { evaluationCommand: options.evaluationCommand } : {}),
    ...(options.evaluationAttachmentCommand
      ? { evaluationAttachmentCommand: options.evaluationAttachmentCommand }
      : {}),
    ...(options.playground ? { playground: options.playground } : {}),
    ...(options.publicUserApp === undefined ? {} : { publicUserApp: options.publicUserApp }),
    agentDefinitions:
      options.agentDefinitions ??
      ({
        listAvailable: async () => [
          {
            definition: { id: "agent_default" },
            revision: {
              content: {
                displayName: "Hoox 默认助手",
                description: "Hoox 默认 Agent",
                suggestedQuestions: [],
              },
            },
          },
        ],
        readVisibleCurrent: async (_tenantId: string, definitionId: string) =>
          definitionId === "agent_default"
            ? {
                definition: { id: "agent_default" },
                revision: {
                  content: {
                    displayName: "Hoox 默认助手",
                    description: "Hoox 默认 Agent",
                    suggestedQuestions: [],
                  },
                },
              }
            : undefined,
      } as unknown as NonNullable<ApiDependencies["agentDefinitions"]>),
    ...(options.enableCreate === false
      ? {}
      : {
          createCapability: createApiCreateCapability({
            threadCreation: state,
            enqueueOutbox: state,
            threadInputs: state,
          }),
        }),
    archiveThread: state,
    renamePersonalThread: state,
    cursorCodec: createThreadCursorCodec({
      activeKid: "test-key",
      keys: [{ kid: "test-key", secret: Buffer.alloc(32, 7).toString("base64url") }],
      clock,
      ttlMilliseconds: 60_000,
      maximumTtlMilliseconds: 60_000,
    }),
    readiness: { probe: async () => undefined },
    clock,
    ids: {
      thread: () => threadId(`thread_${++threadSequence}`),
      run: () => runId(`run_${++runSequence}`),
      workspace: () => workspaceId(`workspace_${++workspaceSequence}`),
    },
    ...(options.resourceAttachments === undefined
      ? {}
      : { resourceAttachments: options.resourceAttachments }),
    ...(options.resourceUploads === undefined ? {} : { resourceUploads: options.resourceUploads }),
    ...(options.resourceFilesystem === undefined
      ? {}
      : { resourceFilesystem: options.resourceFilesystem }),
    ...(options.skillCenter === undefined ? {} : { skillCenter: options.skillCenter }),
    ...(options.historyFiles === undefined ? {} : { historyFiles: options.historyFiles }),
    ...(options.historyBlobs === undefined ? {} : { blobs: options.historyBlobs }),
    ...(options.readUserAppFeaturePolicy === undefined
      ? {}
      : { readUserAppFeaturePolicy: options.readUserAppFeaturePolicy }),
    ...(options.teamCollaboration === undefined
      ? {}
      : { teamCollaboration: options.teamCollaboration }),
    ...(options.personalizations === undefined
      ? {}
      : { personalizations: options.personalizations }),
    ...(options.scheduledTasks === undefined ? {} : { scheduledTasks: options.scheduledTasks }),
    ...(options.teamRuntimeAccess === undefined
      ? {}
      : { teamRuntimeAccess: options.teamRuntimeAccess }),
    ...(options.threadForks === undefined ? {} : { threadForks: options.threadForks }),
    ...(options.threadContext !== undefined
      ? { threadContext: options.threadContext }
      : options.enableThreadContext === true
        ? {
            threadContext: {
              listMessages: async ({ scope, threadId }) =>
                scope.tenantId === "tenant_owner_a" && threadId === "thread_1"
                  ? {
                      outcome: "found" as const,
                      items: [
                        {
                          sequence: 1,
                          runId: "run_1",
                          role: "user" as const,
                          text: options.threadContextUserText ?? "Run A",
                          createdAt: baseTime,
                        },
                        {
                          sequence: 2,
                          runId: "run_1",
                          role: "assistant" as const,
                          text: "Run A 回复",
                          phase: "final_answer" as const,
                          createdAt: baseTime,
                        },
                      ],
                      hasMore: false,
                      ...(options.threadContextHasClientToolHistory === undefined
                        ? {}
                        : { hasClientToolHistory: options.threadContextHasClientToolHistory }),
                    }
                  : { outcome: "not_found" as const },
            },
          }
        : {}),
    ...(options.enableThreadContinuity === true
      ? {
          threadContinuity: {
            getStatus: async ({ scope, threadId }) =>
              scope.tenantId === "tenant_owner_a" && threadId === "thread_1"
                ? {
                    outcome: "found" as const,
                    status: {
                      queueDepth: 2,
                      contextSequence: 9,
                      compactionWindow: 1,
                      sandboxState: "resuming" as const,
                    },
                  }
                : { outcome: "not_found" as const },
          },
        }
      : {}),
    ...(options.enableExperience === true
      ? {
          experience: {
            listEvents: async ({ runId, after, limit }) => {
              if (runId !== "run_1") return { outcome: "not_found" } as const;
              return {
                outcome: "found" as const,
                attemptId: "attempt_1",
                events: [
                  {
                    sequence: 1,
                    kind: "attempt_state_changed",
                    payload: { status: "running", stage: "model_execution_started" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 2,
                    kind: "agent_event",
                    payload: { type: "message.delta", delta: "正在处理" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 3,
                    kind: "agent_event",
                    payload: { type: "thinking.started" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 4,
                    kind: "agent_event",
                    payload: { type: "thinking.delta", delta: "检查依赖" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 5,
                    kind: "agent_event",
                    payload: { type: "thinking.completed" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 6,
                    kind: "agent_event",
                    payload: {
                      type: "todo.updated",
                      snapshot: {
                        schemaVersion: 1,
                        version: 1,
                        todos: [{ id: "first", content: "第一步", status: "pending" }],
                      },
                    },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 7,
                    kind: "agent_event",
                    payload: {
                      type: "runtime.notice",
                      level: "error",
                      code: "PROVIDER",
                      message: "模型服务调用失败，本次任务未能完成，请稍后重试。",
                      source: "terminal_fallback",
                    },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 8,
                    kind: "agent_event",
                    payload: { type: "final_answer.committed", callId: "call-final" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 9,
                    kind: "agent_event",
                    payload: { type: "tool.arguments.preview", text: "先核对数据。" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 10,
                    kind: "agent_event",
                    payload: { type: "milestone.recorded", id: "ms_1", text: "数据已核对。" },
                    occurredAt: baseTime,
                  },
                  {
                    sequence: 11,
                    kind: "agent_event",
                    payload: {
                      type: "tool.completed",
                      name: "http__lookup",
                      callId: "lookup",
                      isError: true,
                      failure: {
                        code: "EXTERNAL_TOOL_REJECTED",
                        message: "请求被拒绝",
                        httpStatus: 422,
                      },
                    },
                    occurredAt: baseTime,
                  },
                ]
                  .filter((event) => event.sequence > after)
                  .slice(0, limit),
                hasMore: false,
              };
            },
            listArtifacts: async ({ runId }) =>
              runId === "run_1"
                ? {
                    outcome: "found" as const,
                    artifacts: options.includeArtifact ? [configuredArtifact] : [],
                  }
                : { outcome: "not_found" as const },
            getArtifact: async ({ runId, artifactId }) => {
              if (
                runId !== "run_1" ||
                !options.includeArtifact ||
                artifactId !== configuredArtifact.id
              ) {
                return { outcome: "not_found" as const };
              }
              artifactReadCount += 1;
              const confirmationDrift = options.confirmationDrift;
              return {
                outcome: "found" as const,
                artifact:
                  confirmationDrift !== undefined && artifactReadCount >= 2
                    ? {
                        ...configuredArtifact,
                        ...(confirmationDrift === "authorizationRevision"
                          ? {
                              authorizationRevision: `${configuredArtifact.authorizationRevision}:changed`,
                            }
                          : {}),
                        ...(confirmationDrift === "tenantId"
                          ? { tenantId: tenantId("tenant_owner_b") }
                          : {}),
                        ...(confirmationDrift === "threadId"
                          ? { threadId: threadId("thread_2") }
                          : {}),
                        ...(confirmationDrift === "runId"
                          ? { runId: alternateExperienceRunId }
                          : {}),
                        ...(confirmationDrift === "artifactId" ? { id: "artifact_2" } : {}),
                        ...(confirmationDrift === "resourceVersionId"
                          ? { resourceVersionId: "resource_version_2" }
                          : {}),
                        ...(confirmationDrift === "mediaType"
                          ? { mediaType: "application/pdf" }
                          : {}),
                        ...(confirmationDrift === "sizeBytes" ? { sizeBytes: 43 } : {}),
                        blob: {
                          ...configuredArtifact.blob,
                          ...(confirmationDrift === "blobTenantId"
                            ? { tenantId: tenantId("tenant_owner_b") }
                            : {}),
                          ...(confirmationDrift === "blobPurpose"
                            ? { purpose: "preview" as const }
                            : {}),
                          ...(confirmationDrift === "blobSha256" ? { sha256: "b".repeat(64) } : {}),
                          ...(confirmationDrift === "blobSize" ? { size: 43 } : {}),
                          ...(confirmationDrift === "blobMediaType"
                            ? { mediaType: "application/pdf" }
                            : {}),
                          ...(confirmationDrift === "blobIncarnationId"
                            ? { incarnationId: "00000000-0000-4000-8000-000000000002" }
                            : {}),
                          ...(confirmationDrift === "physicalObjectKey"
                            ? {
                                physicalObjectKey: `${configuredArtifact.blob.physicalObjectKey}-changed`,
                              }
                            : {}),
                        },
                      }
                    : configuredArtifact,
              };
            },
          } satisfies RunExperienceReadPort,
          ...(options.includeArtifact
            ? {
                blobs: {
                  getBytes: async () => {
                    if (options.blobFailure !== undefined) throw options.blobFailure;
                    return blobBytes;
                  },
                  presignDownload: async (input: Parameters<BlobStore["presignDownload"]>[0]) => {
                    if (options.blobFailure !== undefined) throw options.blobFailure;
                    presignInputs.push(input);
                    return "http://127.0.0.1:19000/short-lived-download";
                  },
                } as unknown as BlobStore,
              }
            : {}),
        }
      : {}),
    ...(options.enableModelWireTrace === true
      ? {
          modelWireTraces: {
            list: async ({ runId, threadId, after }) => {
              if (options.modelWireTraceListFailure !== undefined) {
                if (typeof options.modelWireTraceListFailure === "function") {
                  await options.modelWireTraceListFailure();
                } else {
                  throw options.modelWireTraceListFailure;
                }
              }
              if (
                options.modelWireTracePaginated === true &&
                runId === "run_1" &&
                threadId === "thread_1"
              ) {
                const second = {
                  ...configuredModelWireTraceBody.metadata,
                  modelTurn: configuredModelWireTraceBody.metadata.modelTurn + 1,
                  createdAt: "2099-07-26T08:00:01.000Z",
                };
                return after === undefined
                  ? {
                      outcome: "found" as const,
                      records: [configuredModelWireTraceBody.metadata],
                      hasMore: true,
                      nextCursor: {
                        createdAt: configuredModelWireTraceBody.metadata.createdAt,
                        attemptId: configuredModelWireTraceBody.metadata.attemptId,
                        modelTurn: configuredModelWireTraceBody.metadata.modelTurn,
                        transportAttempt: configuredModelWireTraceBody.metadata.transportAttempt,
                        part: configuredModelWireTraceBody.metadata.part,
                      },
                    }
                  : { outcome: "found" as const, records: [second], hasMore: false };
              }
              return runId === "run_1" && threadId === "thread_1"
                ? {
                    outcome: "found" as const,
                    records: [configuredModelWireTraceBody.metadata],
                    hasMore: false,
                  }
                : { outcome: "not_found" as const };
            },
            getBody: async ({ runId, threadId, attemptId, modelTurn, transportAttempt, part }) => {
              if (
                runId !== "run_1" ||
                threadId !== "thread_1" ||
                attemptId !== configuredModelWireTraceBody.metadata.attemptId ||
                modelTurn !== configuredModelWireTraceBody.metadata.modelTurn ||
                transportAttempt !== configuredModelWireTraceBody.metadata.transportAttempt ||
                part !== configuredModelWireTraceBody.metadata.part
              ) {
                return { outcome: "not_found" as const };
              }
              modelWireTraceReadCount += 1;
              if (
                modelWireTraceReadCount >= 2 &&
                options.modelWireTraceConfirmationMissing === true
              ) {
                return { outcome: "not_found" as const };
              }
              return {
                outcome: "found" as const,
                body:
                  modelWireTraceReadCount >= 2 &&
                  options.modelWireTraceConfirmationBody !== undefined
                    ? options.modelWireTraceConfirmationBody
                    : configuredModelWireTraceBody,
              };
            },
          } satisfies ModelWireTraceReadPort,
          blobs: {
            getBytes: async () => {
              modelWireTraceBlobReadCount += 1;
              if (options.modelWireTraceBlobFailure !== undefined) {
                throw options.modelWireTraceBlobFailure;
              }
              return options.modelWireTraceReturnedBytes ?? modelWireTraceBytes;
            },
          } as unknown as BlobStore,
        }
      : {}),
  };
  const app =
    options.isolated === true
      ? createApiApp(dependencies, { logger: false })
      : acquireSharedApiApp({ dependencies, state });
  return {
    app,
    state,
    dependencies,
    ownerA,
    ownerB,
    presignInputs,
    modelWireTraceStats: {
      blobReads: () => modelWireTraceBlobReadCount,
      authorizationReads: () => modelWireTraceReadCount,
    },
    defaultModelWireTraceBody,
  };
}

async function createModelWireTraceRun(app: FastifyInstance): Promise<void> {
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": "model-wire-thread-0001",
        },
        payload: { title: "模型报文诊断" },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": "model-wire-run-0001",
        },
        payload: { input: "生成诊断" },
      })
    ).statusCode,
  ).toBe(200);
}

const openApps: { close(): Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

describe("工作台 Agent 路由", () => {
  it.each([
    ["/v1/threads", { title: "草稿", revisionId: "revision_draft" }],
    ["/v1/threads", { title: "草稿", origin: "playground" }],
    ["/v1/threads/thread_1/runs", { input: "运行草稿", revisionId: "revision_draft" }],
    ["/v1/threads/thread_1/runs", { input: "冒用来源", origin: "playground" }],
    [
      "/v1/threads/thread_1/inputs",
      { input: "转 follow-up", mode: "follow_up", origin: "playground" },
    ],
  ] as const)("普通受理拒绝 Playground 专属字段：%s %j", async (url, payload) => {
    const { app, state } = fixture();
    openApps.push(app);
    const result = await app.inject({
      method: "POST",
      url,
      payload,
      headers: { authorization: "Bearer token-a", "idempotency-key": "forged-playground-1" },
    });
    expect(result.statusCode).toBe(400);
    expect(state.threads.size).toBe(0);
    expect(state.runs.size).toBe(0);
  });

  it("公开用户端入口只返回展示字段；会话创建忽略客户端指定的 Agent，关闭返回 404", async () => {
    const agent = {
      id: "agent_orders",
      displayName: "订单助手",
      description: "跟进发货与售后",
      welcomeMessage: "你好，想查询哪份订单？",
      suggestedQuestions: ["汇总本周待发货订单"],
      operatorInstructions: "不应公开",
    };
    const read = vi.fn<NonNullable<ApiDependencies["publicUserApp"]>["read"]>();
    read.mockResolvedValue({ enabled: true, agent });
    const { app } = fixture({ publicUserApp: { read } });
    openApps.push(app);
    const publicResponse = await app.inject({ method: "GET", url: "/v1/public/user-app" });
    expect(publicResponse.statusCode).toBe(200);
    expect(publicResponse.headers["cache-control"]).toBe("no-store");
    expect(publicResponse.json().data).toMatchObject({ enabled: true, agent: { id: agent.id } });
    expect(publicResponse.json().data.agent).not.toHaveProperty("operatorInstructions");
    const create = () =>
      app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a", "idempotency-key": "customer-order-review" },
        payload: { title: "归档待发货订单", agentDefinitionId: "agent_missing" },
      });
    const created = await create();
    expect(created.statusCode).toBe(200);
    expect(created.json().data.agentDefinitionId).toBe(agent.id);
    read.mockResolvedValue(undefined);
    const disabled = await app.inject({ url: "/v1/public/user-app" });
    expect(disabled.statusCode).toBe(404);
    expect(disabled.json().error.code).toBe("NOT_FOUND");
    expect((await app.inject({ method: "HEAD", url: "/v1/public/user-app" })).statusCode).toBe(404);
    expect((await create()).statusCode).toBe(404);
  });

  it("仅返回展示字段，并将选中 Agent 固定到新 Thread", async () => {
    const visible = {
      id: "agent_sales",
      displayName: "销售助手",
      description: "帮助整理销售跟进",
      welcomeMessage: "今天想跟进哪位客户？",
      suggestedQuestions: ["整理本周线索"],
      operatorInstructions: "不得返回此字段",
    };
    const agentDefinitions = {
      listAvailable: vi.fn(async () => [
        { definition: { id: "agent_sales" }, revision: { content: visible } },
      ]),
      readVisibleCurrent: vi.fn(async () => ({
        definition: { id: "agent_sales" },
        revision: { content: visible },
      })),
    } as unknown as NonNullable<ApiDependencies["agentDefinitions"]>;
    const { app, state } = fixture({ agentDefinitions });
    openApps.push(app);
    const listed = await app.inject({
      method: "GET",
      url: "/v1/agents",
      headers: { authorization: "Bearer token-a" },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data.items).toEqual([
      {
        id: "agent_sales",
        displayName: visible.displayName,
        description: visible.description,
        welcomeMessage: visible.welcomeMessage,
        suggestedQuestions: visible.suggestedQuestions,
      },
    ]);
    expect(listed.body).not.toContain("operatorInstructions");

    const created = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "agent-thread-0001" },
      payload: { title: "客户跟进", agentDefinitionId: "agent_sales" },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.agentDefinitionId).toBe("agent_sales");
    expect([...state.threads.values()][0]?.entity.agentDefinitionId).toBe("agent_sales");
  });

  it("省略 Agent 选择器时保留内建默认 Agent，不查询 AgentDefinition 目录", async () => {
    const readVisibleCurrent = vi.fn(async () => {
      throw new Error("省略选择器不应查询目录");
    });
    const agentDefinitions = {
      listAvailable: vi.fn(async () => []),
      readVisibleCurrent,
    } as unknown as NonNullable<ApiDependencies["agentDefinitions"]>;
    const { app } = fixture({ agentDefinitions });
    openApps.push(app);

    const created = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "agent-thread-default" },
      payload: { title: "默认体验" },
    });

    expect(created.statusCode).toBe(200);
    expect(created.json().data.agentDefinitionId).toBe("agent_default");
    expect(readVisibleCurrent).not.toHaveBeenCalled();
  });

  it("对 RLS 不可见的 Agent 统一返回 404，对仍可见但缺少发布 Revision 的 Agent 返回 409", async () => {
    let visible = false;
    let hasRevision = true;
    const agentDefinitions = {
      listAvailable: vi.fn(async () => []),
      readVisibleCurrent: vi.fn(async () =>
        visible
          ? {
              definition: { id: "agent_hidden" },
              ...(hasRevision
                ? {
                    revision: {
                      content: { displayName: "已发布", description: "", suggestedQuestions: [] },
                    },
                  }
                : {}),
            }
          : undefined,
      ),
    } as unknown as NonNullable<ApiDependencies["agentDefinitions"]>;
    const { app } = fixture({ agentDefinitions });
    openApps.push(app);
    const request = () =>
      app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a", "idempotency-key": "agent-thread-0002" },
        payload: { title: "边界验证", agentDefinitionId: "agent_hidden" },
      });
    const hidden = await request();
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).not.toContain("agent_hidden");
    visible = true;
    hasRevision = false;
    const unavailable = await request();
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json().error.code).toBe("AGENT_REVISION_UNAVAILABLE");
  });
});

describe("管理员 Playground 受理", () => {
  const request = {
    method: "POST" as const,
    url: "/v1/playground/runs",
    headers: { authorization: "Bearer token-a", "idempotency-key": "playground-test-1" },
    payload: { definitionId: "agent_test", revisionId: "revision_draft", message: "你好" },
  };
  it("内部评测命令拒绝普通会话与过期租约，只返回 Run 状态", async () => {
    const token = crypto.randomUUID();
    const execute = vi.fn(async (input: { token: string }) =>
      input.token === token ? ("active" as const) : ("stale" as const),
    );
    const { app } = fixture({ evaluationCommand: { execute } });
    openApps.push(app);
    const post = (bearer: string) =>
      app.inject({
        method: "POST",
        url: "/internal/evaluation-command",
        headers: { authorization: `Bearer ${bearer}` },
        payload: {
          batchId: "batch_owner",
          tenantId: "tenant_owner",
          userId: "user_owner",
          generation: "1",
          plannedRunId: crypto.randomUUID(),
        },
      });
    expect((await post("token-a")).statusCode).toBe(401);
    expect(execute).not.toHaveBeenCalled();
    expect((await post(crypto.randomUUID())).statusCode).toBe(404);
    expect((await post(token)).json()).toEqual({ status: "active" });
  });

  it("内部受保护附件命令端点严格校验证书/UUID 令牌并返回二进制或清理计数", async () => {
    const token = crypto.randomUUID();
    const staleToken = crypto.randomUUID();
    const execute = vi.fn(
      async (input: {
        readonly token: string;
        readonly commandId: string;
        readonly action:
          | "copy_from_source"
          | "read_protected_copy"
          | "delete_released_copy"
          | "cleanup_staging";
      }) => {
        if (input.token === staleToken) return { status: "stale" as const };
        if (input.token !== token) return { status: "unavailable" as const };
        if (input.action === "read_protected_copy") {
          return {
            status: "completed" as const,
            action: "read_protected_copy" as const,
            body: Uint8Array.from([9, 8, 7]),
            mediaType: "application/pdf",
          };
        }
        if (input.action === "cleanup_staging") {
          return {
            status: "completed" as const,
            action: "cleanup_staging" as const,
            cleaned: 2,
          };
        }
        return { status: "completed" as const, action: input.action };
      },
    );
    const { app } = fixture({ evaluationAttachmentCommand: { execute } });
    openApps.push(app);
    const call = (bearer: string, action: string) =>
      app.inject({
        method: "POST",
        url: "/internal/evaluation-attachment-command",
        headers: { authorization: `Bearer ${bearer}` },
        payload: { commandId: "cmd_1", action },
      });
    expect((await call("not-a-uuid", "copy_from_source")).statusCode).toBe(401);
    expect(execute).not.toHaveBeenCalled();
    expect((await call(staleToken, "copy_from_source")).statusCode).toBe(404);
    expect((await call(crypto.randomUUID(), "copy_from_source")).statusCode).toBe(503);

    const copied = await call(token, "copy_from_source");
    expect(copied.statusCode).toBe(200);
    expect(copied.json()).toEqual({ status: "completed" });

    const cleaned = await call(token, "cleanup_staging");
    expect(cleaned.statusCode).toBe(200);
    expect(cleaned.json()).toEqual({ status: "completed", cleaned: 2 });

    const read = await call(token, "read_protected_copy");
    expect(read.statusCode).toBe(200);
    expect(read.headers["content-type"]).toContain("application/octet-stream");
    expect(read.headers["x-content-type-options"]).toBe("nosniff");
    expect(read.headers["cache-control"]).toBe("no-store");
    expect(Buffer.from(read.rawPayload)).toEqual(Buffer.from([9, 8, 7]));
  });
  it("只传认证得出的个人身份与精确 Revision；不在响应中回显输入和 Mock", async () => {
    const receipt = { tenantId: "tenant_owner_a", threadId: "thread_test", runId: "run_test" };
    const accept = vi.fn(async () => ({ ...receipt, message: "不能返回" }));
    const { app } = fixture({ playground: { accept } });
    openApps.push(app);
    const result = await app.inject(request);
    expect(result.statusCode).toBe(200);
    expect(result.json().data).toEqual(receipt);
    expect(accept).toHaveBeenCalledWith({
      ...request.payload,
      idempotencyKey: "playground-test-1",
      mocks: {},
      scope: { tenantId: "tenant_owner_a", userId: "user_owner_a" },
    });
  });
  it("将本次 Mock 配置与运行受理原子绑定，不接受客户端来源字段", async () => {
    const accept = vi.fn(async () => ({
      tenantId: "tenant_owner_a",
      threadId: "thread_test",
      runId: "run_test",
    }));
    const { app } = fixture({ playground: { accept } });
    openApps.push(app);
    const mocks = { tool_version_lookup: { result: "simulated" }, client_lookup: null };
    const result = await app.inject({ ...request, payload: { ...request.payload, mocks } });
    expect(result.statusCode).toBe(200);
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ mocks }));
  });

  it("试跑续聊传入 threadId，目标不可见时按不存在处理", async () => {
    const accept = vi.fn(async () => null);
    const { app } = fixture({ playground: { accept } });
    openApps.push(app);
    const threadId = "thread_playground";
    const reply = await app.inject({ ...request, payload: { ...request.payload, threadId } });
    expect(reply.statusCode).toBe(404);
    expect(reply.json().error.code).toBe("NOT_FOUND");
    expect(accept).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId }));
  });

  it("不是 Agent 管理员时不确认受理；不能切换 Tenant 或使用集成 Key", async () => {
    const accept = vi.fn(async () => undefined);
    const owner = personalBundle("owner_a");
    const apiKeys = {
      authenticateKey: vi.fn(async () => ({
        tenantId: owner.tenant.id,
        userId: owner.user.id,
        apiKeyId: "key_test",
        scopes: ["runs:create"],
      })),
    } as unknown as NonNullable<ApiDependencies["apiKeys"]>;
    const { app } = fixture({ playground: { accept }, apiKeys });
    openApps.push(app);
    expect((await app.inject(request)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          ...request,
          headers: { ...request.headers, "x-tenant-id": "tenant_owner_b" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          ...request,
          headers: { ...request.headers, authorization: `Bearer ${createApiKeyToken()}` },
        })
      ).statusCode,
    ).toBe(403);
    expect(accept).toHaveBeenCalledTimes(1);
  });
  it.each([
    { origin: "playground" },
    { tenantId: "tenant_elsewhere" },
    { actorUserId: "user_admin" },
  ])("不接受客户端身份、来源或未接线的 Mock：%j", async (extra) => {
    const accept = vi.fn(async () => undefined);
    const { app } = fixture({ playground: { accept } });
    openApps.push(app);
    expect(
      (await app.inject({ ...request, payload: { ...request.payload, ...extra } })).statusCode,
    ).toBe(400);
    expect(accept).not.toHaveBeenCalled();
  });

  it("只在 Playground 交换 CLI 委托，不接受客户端改写工作区", async () => {
    const accept = vi.fn(async () => undefined);
    const acceptCli = vi.fn(async () => ({
      tenantId: "tenant_owner_a",
      runId: "run_example",
      threadId: "thread_example",
    }));
    const { app } = fixture({ playground: { accept, acceptCli } });
    openApps.push(app);
    const headers = { ...request.headers, authorization: `Bearer hoox_at_${"a".repeat(43)}` };
    expect(
      (await app.inject({ ...request, headers: { ...headers, "x-tenant-id": "tenant_owner_b" } }))
        .statusCode,
    ).toBe(404);
    expect(acceptCli).not.toHaveBeenCalled();
    expect((await app.inject({ ...request, headers })).json().data.runId).toBe("run_example");
    expect(acceptCli).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
    expect((await app.inject({ method: "GET", url: "/v1/agents", headers })).statusCode).toBe(401);
  });
});

describe("API Key 路由授权", () => {
  it("公开反馈路由支持读取、修改、撤销并校验附言边界", async () => {
    const execute = vi
      .fn<NonNullable<ApiDependencies["runFeedback"]>["execute"]>()
      .mockResolvedValueOnce({ feedback: null })
      .mockResolvedValueOnce({
        feedback: {
          runId: "run_1",
          revisionId: "revision_1",
          userId: "user_owner_a",
          rating: "up",
          comment: "有帮助",
          createdAt: baseTime,
          updatedAt: baseTime,
        },
      })
      .mockResolvedValueOnce({ feedback: null });
    const { app } = fixture({ runFeedback: { execute } });
    openApps.push(app);
    const url = "/v1/threads/thread_1/runs/run_1/feedback";
    const headers = { authorization: "Bearer token-a", "x-tenant-id": "tenant_owner_a" };
    expect((await app.inject({ method: "GET", url, headers })).json().data).toEqual({
      feedback: null,
    });
    expect(
      (
        await app.inject({
          method: "PUT",
          url,
          headers,
          payload: { rating: "up", comment: "有帮助" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject({ method: "DELETE", url, headers })).json().data).toEqual({
      feedback: null,
    });
    expect(execute).toHaveBeenCalledTimes(3);
    expect(
      (
        await app.inject({
          method: "PUT",
          url,
          headers,
          payload: { rating: "up", comment: "x".repeat(2001) },
        })
      ).statusCode,
    ).toBe(400);
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("通过真实 HTTP 区分缺少和显式发送空的 Hoox-End-User", async () => {
    const token = createApiKeyToken();
    const owner = personalBundle("owner_a");
    const mapEndUser = vi.fn();
    const { app } = fixture({
      isolated: true,
      apiKeys: {
        authenticateKey: async () => ({
          userId: owner.user.id,
          tenantId: owner.tenant.id,
          apiKeyId: "key_read_only",
          scopes: ["threads:read", "runs:read"],
        }),
        mapEndUser,
      } as unknown as NonNullable<ApiDependencies["apiKeys"]>,
    });
    openApps.push(app);
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const authorization = `Bearer ${token}`;
    const threads = `${origin}/v1/threads`;
    const noDeclaration = await fetch(threads, { headers: { authorization } });
    expect(noDeclaration.status).toBe(200);
    await noDeclaration.body?.cancel();
    const empty = await fetch(threads, {
      headers: { authorization, "Hoox-End-User": "" },
    });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(mapEndUser).not.toHaveBeenCalled();

    const feedback = await fetch(`${threads}/thread_1/runs/run_1/feedback`, {
      headers: { authorization },
    });
    expect(feedback.status).toBe(400);
    expect(await feedback.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        message: "请提供 Hoox-End-User 请求头",
        retryable: false,
      },
    });
  });

  it("按 API Key 空间授权上传文件下载，并对作用域与空间失败关闭", async () => {
    const token = createApiKeyToken();
    const owner = personalBundle("owner_a");
    let grantedScopes: readonly string[] = ["threads:read"];
    const file = {
      resourceId: resourceId("resource_public_1"),
      versionId: resourceVersionId("resource_version_public_1"),
      name: "资料.txt",
      path: "/resources/resource_public_1/resource_version_public_1/资料.txt",
      mediaType: "text/plain",
      sizeBytes: 4,
      object: {
        tenantId: owner.tenant.id,
        purpose: "resource" as const,
        sha256: "a".repeat(64),
        size: 4,
        mediaType: "text/plain",
        incarnationId: "incarnation_public_1",
        physicalObjectKey: "resources/public-1",
      },
    };
    let driftOnConfirmation = false;
    let cloudEnabled = true;
    let resolveCount = 0;
    const resolve = vi.fn(async ({ tenantId }: { tenantId: string }) => {
      resolveCount += 1;
      if (tenantId !== owner.tenant.id) return undefined;
      return driftOnConfirmation && resolveCount % 2 === 0
        ? { ...file, object: { ...file.object, physicalObjectKey: "resources/drifted" } }
        : file;
    });
    const apiKeys = {
      authenticateKey: vi.fn(async () => ({
        userId: owner.user.id,
        tenantId: owner.tenant.id,
        apiKeyId: "key_test",
        scopes: grantedScopes,
      })),
    } as unknown as NonNullable<ApiDependencies["apiKeys"]>;
    const blobs = {
      presignDownload: vi.fn(async () => "https://objects.example.test/signed"),
    } as unknown as BlobStore;
    const upload = vi.fn(async () => ({
      resourceId: file.resourceId,
      versionId: file.versionId,
      name: file.name,
      path: file.path,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
    }));
    const { app } = fixture({
      apiKeys,
      resourceUploads: { upload },
      resourceFilesystem: {
        catalog: { list: async () => [], resolve },
        resolveCloudDownload: async (input) => {
          if (!cloudEnabled) throw new UserAppFeatureDisabledError("cloudDrive");
          return resolve(input);
        },
        threadAttachments: {
          resolveThreadAttachment: async (input) =>
            input.threadId === "thread_own" ? resolve(input.context) : undefined,
        },
        capabilities: {} as NonNullable<ApiDependencies["resourceFilesystem"]>["capabilities"],
      },
      historyBlobs: blobs,
    });
    openApps.push(app);
    const url = "/v1/resources/resource_public_1/versions/resource_version_public_1/download";
    expect(
      (
        await app.inject({
          method: "GET",
          url,
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(403);
    grantedScopes = ["runs:read"];
    const downloaded = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.json().data).toMatchObject({
      resourceId: file.resourceId,
      versionId: file.versionId,
      url: "https://objects.example.test/signed",
      expiresInSeconds: 300,
    });
    expect(resolve).toHaveBeenCalledTimes(2);
    driftOnConfirmation = true;
    expect(
      (
        await app.inject({
          method: "GET",
          url,
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(404);
    cloudEnabled = false;
    driftOnConfirmation = false;
    const gated = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(gated.statusCode).toBe(403);
    expect(gated.json().error.code).toBe("FEATURE_DISABLED");
    const attachment = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_own/attachments/resource_public_1/versions/resource_version_public_1/download",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(attachment.statusCode).toBe(200);
    const unrelated = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_other/attachments/resource_public_1/versions/resource_version_public_1/download",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(unrelated.statusCode).toBe(404);
    cloudEnabled = true;
    grantedScopes = ["runs:create"];
    const uploadRequest = {
      method: "POST" as const,
      url: "/v1/resources/uploads",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "idempotency-key": "api-key-upload-file-0001",
        "x-file-name": "notes.txt",
      },
      payload: Buffer.from("note"),
    };
    const uploaded = await app.inject(uploadRequest);
    expect(uploaded.statusCode).toBe(200);
    expect(upload).toHaveBeenCalledOnce();
    upload.mockRejectedValueOnce(new ResourceServiceError("CONFLICT", "fixture"));
    const conflict = await app.inject({ ...uploadRequest, payload: Buffer.from("different") });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toMatchObject({ code: "CONFLICT", retryable: false });
    const oversized = await app.inject({
      method: "POST",
      url: "/v1/resources/uploads",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "idempotency-key": "api-key-upload-oversized-01",
        "x-file-name": "large.bin",
      },
      payload: Buffer.alloc(16 * 1_024 * 1_024 + 1),
    });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json().error).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(
      (
        await app.inject({
          method: "GET",
          url,
          headers: { authorization: `Bearer ${token}`, "x-tenant-id": "tenant_owner_b" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("客户端回执校验专用作用域并以映射后的空间提交", async () => {
    const token = createApiKeyToken();
    const owner = personalBundle("owner_a"),
      mapped = personalBundle("owner_b");
    let scopes = ["end-users:represent", "runs:create"];
    const mapEndUser = vi.fn(async () => ({ tenantId: mapped.tenant.id, userId: mapped.user.id }));
    const submit = vi
      .fn<NonNullable<ApiDependencies["clientToolResults"]>["submit"]>()
      .mockResolvedValue("accepted");
    const { app } = fixture({
      apiKeys: {
        authenticateKey: async () => ({
          tenantId: owner.tenant.id,
          userId: owner.user.id,
          apiKeyId: "key_tools",
          scopes,
        }),
        mapEndUser,
      } as unknown as NonNullable<ApiDependencies["apiKeys"]>,
      clientToolResults: { submit },
    });
    openApps.push(app);
    const request = () =>
      app.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs/run_1/tool-results",
        headers: { authorization: `Bearer ${token}`, "hoox-end-user": "customer:42" },
        payload: { callId: "call-1", outcome: "succeeded", result: "ok" },
      });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/threads/thread_1/runs/run_1/tool-results",
          headers: { authorization: "Bearer token-a" },
          payload: { callId: "call-1", outcome: "succeeded", result: "ok" },
        })
      ).statusCode,
    ).toBe(403);
    const forbidden = await request();
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toEqual({
      code: "FORBIDDEN",
      message: "API Key 缺少作用域：tool-results:submit",
      retryable: false,
    });
    expect(forbidden.body).not.toContain(token);
    expect(submit).not.toHaveBeenCalled();
    expect(mapEndUser).not.toHaveBeenCalled();
    scopes = ["tool-results:submit", "end-users:represent"];
    expect((await request()).json().data).toEqual({ callId: "call-1", accepted: true });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: expect.objectContaining({ tenantId: mapped.tenant.id, userId: mapped.user.id }),
      }),
    );
    submit.mockResolvedValueOnce("conflict");
    expect((await request()).statusCode).toBe(409);
    submit.mockResolvedValueOnce("not_found");
    expect((await request()).statusCode).toBe(404);
  });

  it("公开路由先校验作用域与终端用户声明，再切换到映射用户的个人空间", async () => {
    const token = createApiKeyToken();
    const owner = personalBundle("owner_a");
    const mapped = personalBundle("owner_b");
    let scopes: readonly string[] = ["threads:read"];
    let disabled = false;
    const mapEndUser = vi.fn(async () =>
      disabled ? "disabled" : { userId: mapped.user.id, tenantId: mapped.tenant.id },
    );
    const apiKeys = {
      authenticateKey: vi.fn(async () => ({
        userId: owner.user.id,
        tenantId: owner.tenant.id,
        apiKeyId: "key_end_user",
        scopes,
      })),
      mapEndUser,
    } as unknown as NonNullable<ApiDependencies["apiKeys"]>;
    const { app, state } = fixture({ apiKeys });
    openApps.push(app);
    const headers = { authorization: `Bearer ${token}`, "hoox-end-user": "customer:42" };
    const missingRepresentation = await app.inject({ method: "GET", url: "/v1/threads", headers });
    expect(missingRepresentation.statusCode).toBe(403);
    expect(missingRepresentation.json().error.message).toContain("end-users:represent");
    expect(mapEndUser).not.toHaveBeenCalled();
    scopes = ["end-users:represent"];
    expect((await app.inject({ method: "GET", url: "/v1/threads", headers })).statusCode).toBe(403);
    expect(mapEndUser).not.toHaveBeenCalled();
    scopes = ["threads:read", "threads:create", "runs:create", "end-users:represent"];
    for (const externalId of ["", "bad id", "bad,joined", "a".repeat(129)]) {
      const invalid = await app.inject({
        method: "GET",
        url: "/v1/threads",
        headers: { ...headers, "hoox-end-user": externalId },
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().error.message).toContain("Hoox-End-User");
      expect(invalid.body).not.toContain(token);
    }
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads",
          headers: { ...headers, "hoox-end-user": ["alice", "bob"] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads",
          headers: { authorization: "Bearer token-a", "hoox-end-user": "customer:42" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads",
          headers: { ...headers, "x-tenant-id": mapped.tenant.id },
        })
      ).statusCode,
    ).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/teams", headers })).statusCode).toBe(404);
    expect(mapEndUser).not.toHaveBeenCalled();
    const created = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        ...headers,
        "content-type": "application/json",
        "idempotency-key": "mapped-thread-0001",
      },
      payload: { title: "映射空间" },
    });
    expect(created.statusCode).toBe(200);
    expect([...state.threads.values()][0]?.entity.tenantId).toBe(mapped.tenant.id);
    expect([...state.threads.values()][0]?.entity.createdByUserId).toBe(mapped.user.id);
    const run = await app.inject({
      method: "POST",
      url: `/v1/threads/${created.json().data.id}/runs`,
      headers: {
        ...headers,
        "content-type": "application/json",
        "idempotency-key": "mapped-run-000001",
      },
      payload: { input: "映射用户的输入" },
    });
    expect(run.statusCode).toBe(200);
    expect([...state.runs.values()][0]?.entity.tenantId).toBe(mapped.tenant.id);
    expect(state.createdRunOrigins).toEqual(["api"]);
    expect(mapEndUser).toHaveBeenCalledWith(
      expect.objectContaining({
        externalId: "customer:42",
        principal: expect.objectContaining({ userId: owner.user.id }),
      }),
    );
    disabled = true;
    expect((await app.inject({ method: "GET", url: "/v1/threads", headers })).statusCode).toBe(403);
  });

  it("公开创建 Run 时将 API 来源传入持久化边界", async () => {
    const token = createApiKeyToken();
    const owner = personalBundle("owner_a");
    let grantedScopes: readonly ("threads:create" | "runs:create")[] = ["threads:create"];
    const apiKeys = {
      authenticateKey: vi.fn(async () => ({
        userId: owner.user.id,
        tenantId: owner.tenant.id,
        apiKeyId: "key_test",
        scopes: grantedScopes,
      })),
    } as unknown as NonNullable<ApiDependencies["apiKeys"]>;
    const { app, state } = fixture({ apiKeys });
    openApps.push(app);
    const thread = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": "api-origin-thread-0001",
      },
      payload: { title: "API 来源" },
    });
    expect(thread.statusCode).toBe(200);
    grantedScopes = ["runs:create"];
    const run = await app.inject({
      method: "POST",
      url: `/v1/threads/${thread.json().data.id}/runs`,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": "api-origin-run-000001",
      },
      payload: { input: "从 API 启动" },
    });
    expect(run.statusCode).toBe(200);
    expect(state.createdRunOrigins).toEqual(["api"]);
  });

  it("只允许显式声明且具备作用域的路由，并拒绝访问 Key 管理接口", async () => {
    const token = createApiKeyToken();
    const owner = personalBundle("owner_a");
    let grantedScopes: readonly ("threads:read" | "runs:read")[] = ["threads:read"];
    let keyEnabled = true;
    const apiKeys = {
      authenticateKey: vi.fn(async () =>
        keyEnabled
          ? {
              userId: owner.user.id,
              tenantId: owner.tenant.id,
              apiKeyId: "key_test",
              scopes: grantedScopes,
            }
          : undefined,
      ),
      list: vi.fn(),
      create: vi.fn(),
      revoke: vi.fn(),
    } as unknown as NonNullable<ApiDependencies["apiKeys"]>;
    const { app } = fixture({
      apiKeys,
      enableThreadContext: true,
      enableThreadContinuity: true,
    });
    openApps.push(app);

    const allowedRead = await app.inject({
      method: "GET",
      url: "/v1/threads/missing-thread",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(allowedRead.statusCode).toBe(404);
    expect(allowedRead.body).not.toContain(token);

    const agentsRead = await app.inject({
      method: "GET",
      url: "/v1/agents",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(agentsRead.statusCode).toBe(200);

    for (const url of [
      "/v1/threads/thread_1/inputs/receipt_internal",
      "/v1/threads/thread_1/context",
      "/v1/threads/thread_1/continuity",
    ]) {
      expect(
        (
          await app.inject({
            method: "GET",
            url,
            headers: { authorization: `Bearer ${token}` },
          })
        ).statusCode,
      ).toBe(403);
    }
    const createWithoutScope = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": "api-key-create-thread-01",
      },
      payload: { title: "无创建作用域" },
    });
    expect(createWithoutScope.statusCode).toBe(403);
    expect(createWithoutScope.body).not.toContain(token);

    const crossTenant = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: `Bearer ${token}`, "x-tenant-id": "tenant_owner_b" },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.body).not.toContain(token);

    grantedScopes = ["runs:read"];
    const missingScope = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(missingScope.statusCode).toBe(403);
    expect(missingScope.body).not.toContain(token);

    const missingAgentReadScope = await app.inject({
      method: "GET",
      url: "/v1/agents",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(missingAgentReadScope.statusCode).toBe(403);

    const management = await app.inject({
      method: "GET",
      url: "/v1/api-keys",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(management.statusCode).toBe(404);
    expect(apiKeys.list).not.toHaveBeenCalled();

    keyEnabled = false;
    const invalid = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(invalid.statusCode).toBe(401);
    expect(invalid.body).not.toContain(token);
  });
});

describe("Fastify API 契约", () => {
  it("匿名读取功能开关只返回实际部署可用的业务能力，且不缓存", async () => {
    const { app } = fixture({
      readUserAppFeaturePolicy: async () => ({
        teams: true,
        cloudDrive: true,
        skillCenter: false,
        personalization: true,
        scheduledTasks: true,
      }),
      personalizations: {} as NonNullable<ApiDependencies["personalizations"]>,
      scheduledTasks: {} as NonNullable<ApiDependencies["scheduledTasks"]>,
    });
    try {
      const response = await app.inject({ url: "/v1/public/user-app/features" });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json().data).toEqual({
        teams: false,
        cloudDrive: false,
        skillCenter: false,
        personalization: true,
        scheduledTasks: true,
      });
    } finally {
      await app.close();
    }
  });

  it.each([
    [false, false],
    [true, true],
    [undefined, true],
  ])("绑定 Agent 使用空间 Skill 为 %s 时技能中心开放为 %s", async (uses, expected) => {
    const { app } = fixture({
      readUserAppFeaturePolicy: async () => ({
        teams: false,
        cloudDrive: false,
        skillCenter: true,
        personalization: false,
        scheduledTasks: false,
      }),
      skillCenter: {} as NonNullable<ApiDependencies["skillCenter"]>,
      publicUserApp: { read: async () => undefined, usesTenantSkills: async () => uses },
    });
    try {
      const response = await app.inject({ url: "/v1/public/user-app/features" });
      expect(response.json().data.skillCenter).toBe(expected);
    } finally {
      await app.close();
    }
  });

  it("用户端搜索按当前用户限频并返回 Retry-After", async () => {
    const base = fixture();
    const search = vi.fn(async () => ({ items: [], hasMore: false }));
    const app = createApiApp({ ...base.dependencies, threadSearch: { search } }, { logger: false });
    openApps.push(base.app, app);
    const send = (token: string) =>
      app.inject({
        method: "POST",
        url: "/v1/user-app/threads/search",
        headers: { authorization: `Bearer ${token}` },
        payload: { q: "  窗口  " },
      });
    for (let count = 0; count < 120; count += 1) {
      expect((await send("token-a")).statusCode).toBe(200);
    }
    const limited = await send("token-a");
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toMatch(/^\d+$/u);
    expect(limited.json().error.code).toBe("RATE_LIMITED");
    expect(search).toHaveBeenCalledTimes(120);
    expect(search).toHaveBeenLastCalledWith(
      { tenantId: "tenant_owner_a", userId: "user_owner_a" },
      "窗口",
      20,
    );
    expect((await send("token-b")).statusCode).toBe(200);
  });

  it("公开品牌不依赖独立功能读取，也不回显功能开关", async () => {
    const readUserAppFeaturePolicy = vi.fn(async () => {
      throw new PersistenceError("UNAVAILABLE", "功能策略暂不可用");
    });
    const base = fixture({ readUserAppFeaturePolicy });
    const configuration = { ...DEFAULT_BRANDING, hiddenModules: ["artifacts" as const] };
    const app = createApiApp(
      { ...base.dependencies, publicBranding: { read: async () => configuration } },
      { logger: false },
    );
    openApps.push(base.app, app);
    const response = await app.inject({ url: "/v1/public/branding" });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(configuration);
    expect(readUserAppFeaturePolicy).not.toHaveBeenCalled();
    const features = await app.inject({ url: "/v1/public/user-app/features" });
    expect(features.statusCode).toBe(503);
    expect(features.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");
  });

  it("公开绑定缺少读能力或持久数据时不冒充已停用", async () => {
    const unavailable = fixture();
    const missingData = fixture({
      publicUserApp: {
        read: async () => {
          throw new PersistenceError("UNAVAILABLE", "用户端配置缺失");
        },
      },
    });
    for (const { app } of [unavailable, missingData]) {
      openApps.push(app);
      const response = await app.inject({ url: "/v1/public/user-app" });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");
    }
  });

  it("匿名与普通身份只读取品牌公开投影，端点不提供写操作", async () => {
    const base = fixture();
    const publicBranding = {
      read: vi.fn(async () => ({ ...DEFAULT_BRANDING, productName: "示例平台" })),
    };
    const app = createApiApp({ ...base.dependencies, publicBranding }, { logger: false });
    try {
      for (const headers of [{}, { authorization: "Bearer invalid" }]) {
        const response = await app.inject({ url: "/v1/public/branding", headers });
        expect(response.statusCode).toBe(200);
        expect(response.json().data).toEqual({ ...DEFAULT_BRANDING, productName: "示例平台" });
        expect(response.headers["cache-control"]).toContain("no-store");
      }
      expect(
        (await app.inject({ url: "/v1/public/branding", method: "PUT", payload: DEFAULT_BRANDING }))
          .statusCode,
      ).toBe(404);
      const fallback = await base.app.inject({ url: "/v1/public/branding" });
      expect(fallback.json().data).toEqual(DEFAULT_BRANDING);
    } finally {
      await app.close();
      await base.app.close();
    }
  });
  it("用户 API 不再公开 API Key 与 Webhook 管理路由", async () => {
    const { app } = fixture();
    openApps.push(app);
    for (const [method, url] of [
      ["GET", "/v1/api-keys"],
      ["POST", "/v1/api-keys"],
      ["DELETE", "/v1/api-keys/key_removed"],
      ["POST", "/v1/api-keys/key_removed/rotate"],
      ["GET", "/v1/webhooks"],
      ["POST", "/v1/webhooks"],
      ["POST", "/v1/webhooks/wh_removed/rotate-secret"],
      ["POST", "/v1/webhooks/wh_removed/disable"],
      ["DELETE", "/v1/webhooks/wh_removed"],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(404);
    }
  });
  it("首次管理员入口校验部署令牌，初始化后关闭且普通注册不能提权", async () => {
    let initialized = false;
    const session = {
      profile: { id: "user_setup", email: "setup@example.invalid", displayName: "管理员" },
      accessToken: "hoox_session_test-token-with-more-than-thirty-two-characters",
      expiresAt: "2099-01-01T00:00:00.000Z",
    };
    const localAccounts = {
      register: vi.fn(),
      login: vi.fn(async () => session),
      exchangeBetterAuthIdentity: vi.fn(),
      resolve: vi.fn(async () => ({ userId: userId("user_setup") })),
      getProfile: vi.fn(),
      logout: vi.fn(),
    };
    const administratorAccounts = {
      ...localAccounts,
      register: vi.fn(async () => {
        initialized = true;
        return session;
      }),
    };
    let publisherAccess = true;
    const repository = {
      initialized: async () => initialized,
      isAdministrator: vi.fn(async () => false),
      canStartAdminSession: vi.fn(async () => publisherAccess),
      canAccessControl: vi.fn(async () => true),
    };
    const { app } = fixture({
      localAccounts,
      installation: {
        repository,
        administratorAccounts,
        runtimeEnvironment: "production",
        setupToken: "setup-token-with-at-least-32-characters",
      },
    });
    openApps.push(app);
    const status = await app.inject({ url: "/v1/installation" });
    expect(status.json().data).toEqual({ initialized: false, setupTokenRequired: true });
    expect(status.headers["cache-control"]).toBe("no-store");
    const input = {
      method: "POST" as const,
      url: "/v1/installation/administrator",
      payload: {
        displayName: "管理员",
        email: "setup@example.invalid",
        password: "setup-password",
      },
    };
    expect((await app.inject(input)).statusCode).toBe(401);
    expect(administratorAccounts.register).not.toHaveBeenCalled();
    expect(
      (
        await app.inject({
          ...input,
          headers: { "x-hoox-setup-token": "setup-token-with-at-least-32-characters" },
        })
      ).statusCode,
    ).toBe(200);
    expect(localAccounts.register).not.toHaveBeenCalled();
    expect((await app.inject(input)).statusCode).toBe(409);
    expect(
      (
        await app.inject({
          url: "/v1/auth/admin-principal",
          headers: { authorization: "Bearer hoox_session_test" },
        })
      ).statusCode,
    ).toBe(200);
    expect(repository.canStartAdminSession).toHaveBeenCalledWith("user_setup");
    expect(repository.canAccessControl).not.toHaveBeenCalled();
    const login = await app.inject({
      method: "POST",
      url: "/v1/installation/login",
      payload: { email: "setup@example.invalid", password: "setup-password" },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().data.profile.id).toBe("user_setup");
    expect(localAccounts.logout).not.toHaveBeenCalled();
    publisherAccess = false;
    expect(
      (
        await app.inject({
          url: "/v1/auth/admin-principal",
          headers: { authorization: "Bearer hoox_session_test" },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("仅在装配本地账号能力时暴露注册登录路由", async () => {
    const session = {
      profile: { id: "user_local", displayName: "林晓", email: "lin@example.com" },
      accessToken: "hoox_session_test-token-with-more-than-thirty-two-characters",
      expiresAt: "2099-08-25T08:00:00.000Z",
    };
    const localAccounts = {
      register: vi.fn(async () => session),
      login: vi.fn(async () => session),
      exchangeBetterAuthIdentity: vi.fn(async () => session),
      resolve: vi.fn(async () => undefined),
      getProfile: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    } satisfies NonNullable<ApiDependencies["localAccounts"]>;
    const enabled = fixture({ localAccounts });
    openApps.push(enabled.app);

    const response = await enabled.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { "content-type": "application/json" },
      payload: { displayName: "林晓", email: "lin@example.com", password: "secret12" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual(session);
    expect(localAccounts.register).toHaveBeenCalledWith({
      displayName: "林晓",
      email: "lin@example.com",
      password: "secret12",
    });

    const disabled = fixture();
    openApps.push(disabled.app);
    expect(
      (await disabled.app.inject({ method: "POST", url: "/v1/auth/register" })).statusCode,
    ).toBe(404);
  });

  it.each([
    ["关闭开放注册", { registrationEnabled: false }],
    [
      "停用内置登录",
      { registrationEnabled: true, customOidc: { enabled: true, disableBuiltinLogin: true } },
    ],
  ])("%s时开发注册接口也拒绝建号", async (_name, configuration) => {
    const localAccounts = {
      register: vi.fn(),
      login: vi.fn(),
      exchangeBetterAuthIdentity: vi.fn(),
      resolve: vi.fn(async () => undefined),
      getProfile: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    } satisfies NonNullable<ApiDependencies["localAccounts"]>;
    const base = fixture({ localAccounts });
    const app = createApiApp(
      {
        ...base.dependencies,
        localAccountPasswordRoutes: true,
        embeddedIdentity: {
          handle: vi.fn(),
          publicConfiguration: vi.fn(async () => configuration as never),
          exchange: vi.fn(),
        },
      },
      { logger: false },
    );
    openApps.push(base.app, app);
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers: { "content-type": "application/json" },
      payload: { displayName: "陌生人", email: "stranger@example.com", password: "secret12" },
    });
    expect(response.statusCode).toBe(403);
    expect(localAccounts.register).not.toHaveBeenCalled();
  });
  it("/v1/auth/me 仅根据服务端控制面权限返回管理员能力", async () => {
    const localAccounts = {
      register: vi.fn(),
      login: vi.fn(),
      exchangeBetterAuthIdentity: vi.fn(),
      resolve: vi.fn(async ({ authorization }: { readonly authorization: string | undefined }) =>
        authorization === "Bearer hoox_session_admin" ||
        authorization === "Bearer hoox_session_member"
          ? { userId: userId(authorization.endsWith("admin") ? "user_admin" : "user_member") }
          : undefined,
      ),
      getProfile: vi.fn(async (principal: AuthPrincipal) => ({
        id: principal.userId,
        displayName: "当前用户",
        email: "current@example.invalid",
      })),
      logout: vi.fn(),
    } satisfies NonNullable<ApiDependencies["localAccounts"]>;
    const canAccessControl = vi.fn(async (id: string) => id === "user_admin");
    const { app } = fixture({
      localAccounts,
      installation: {
        repository: {
          initialized: async () => true,
          isAdministrator: async () => false,
          canStartAdminSession: async () => false,
          canAccessControl,
        },
        administratorAccounts: localAccounts,
        runtimeEnvironment: "test",
      },
    });
    openApps.push(app);
    const admin = await app.inject({
      url: "/v1/auth/me",
      headers: { authorization: "Bearer hoox_session_admin" },
    });
    expect(admin.json().data).toMatchObject({ id: "user_admin", canAccessAdmin: true });
    const member = await app.inject({
      url: "/v1/auth/me",
      headers: { authorization: "Bearer hoox_session_member" },
    });
    expect(member.json().data).toMatchObject({ id: "user_member", canAccessAdmin: false });
    expect(canAccessControl.mock.calls.map(([id]) => id)).toEqual(["user_admin", "user_member"]);
  });

  it("Demo 后台访问探针只接受配置管理员的有效 Hoox 会话", async () => {
    const localAccounts = {
      register: vi.fn(),
      login: vi.fn(),
      exchangeBetterAuthIdentity: vi.fn(),
      resolve: vi.fn(
        async ({
          authorization,
        }: {
          readonly authorization: string | undefined;
          readonly requestId: string;
        }) =>
          authorization === "Bearer hoox_session_admin"
            ? { userId: userId("user_demo_admin") }
            : authorization === "Bearer hoox_session_other"
              ? { userId: userId("user_other") }
              : undefined,
      ),
      getProfile: vi.fn(),
      logout: vi.fn(),
    } satisfies NonNullable<ApiDependencies["localAccounts"]>;
    const enabled = fixture({ localAccounts, demoAdminUserId: "user_demo_admin" });
    openApps.push(enabled.app);

    expect(
      (
        await enabled.app.inject({
          method: "GET",
          url: "/v1/auth/demo-admin-access",
          headers: { authorization: "Bearer hoox_session_admin" },
        })
      ).statusCode,
    ).toBe(204);
    for (const authorization of [undefined, "Bearer hoox_session_other"]) {
      const response = await enabled.app.inject({
        method: "GET",
        url: "/v1/auth/demo-admin-access",
        ...(authorization === undefined ? {} : { headers: { authorization } }),
      });
      expect(response.statusCode).toBe(401);
    }
  });

  it("代理 Better Auth 路由并公开启用状态，再交换为 Hoox 会话", async () => {
    const session = {
      profile: { id: "user_identity", displayName: "身份用户", email: "identity@example.com" },
      accessToken: "hoox_session_identity-token-with-more-than-thirty-two-characters",
      expiresAt: "2099-08-25T08:00:00.000Z",
    };
    const embeddedIdentity: NonNullable<ApiDependencies["embeddedIdentity"]> = {
      handle: vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "set-cookie": "better-auth.session=test",
            },
          }),
      ),
      publicConfiguration: vi.fn(async () => ({
        versionToken: 2,
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        smtpPort: 465,
        smtpSecure: true,
        smtpPasswordConfigured: false,
        registrationEnabled: false,
        phoneEnabled: true,
        smsWebhookSecretConfigured: true,
        providers: {
          google: { enabled: true, clientId: "google-client", secretConfigured: true },
          github: { enabled: false, clientId: "", secretConfigured: false },
          wechat: { enabled: false, clientId: "", secretConfigured: false },
          qq: { enabled: false, clientId: "", secretConfigured: false },
        },
      })),
      exchange: vi.fn(async () => session),
    };
    const base = fixture();
    await base.app.close();
    const app = createApiApp({ ...base.dependencies, embeddedIdentity }, { logger: false });
    openApps.push(app);

    const proxied = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { "content-type": "application/json" },
      payload: { email: "identity@example.com", password: "secret12" },
    });
    expect(proxied.statusCode).toBe(200);
    expect(proxied.headers["set-cookie"]).toContain("better-auth.session=test");
    expect(embeddedIdentity.handle).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/auth/sign-in/email", method: "POST" }),
    );

    const config = await app.inject({ method: "GET", url: "/v1/auth/config" });
    expect(config.json().data).toEqual({
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      registrationEnabled: false,
      phoneEnabled: true,
      providers: [
        { key: "google", enabled: true },
        { key: "github", enabled: false },
        { key: "wechat", enabled: false },
        { key: "qq", enabled: false },
      ],
    });
    const exchange = await app.inject({ method: "POST", url: "/v1/auth/exchange" });
    expect(exchange.statusCode).toBe(200);
    expect(exchange.json().data).toEqual(session);
  });

  it("嵌入认证对不支持的方法返回 404", async () => {
    const handle = vi.fn(async () => Response.json({ ok: true }));
    const { dependencies } = fixture();
    const app = createApiApp(
      {
        ...dependencies,
        embeddedIdentity: { handle, publicConfiguration: vi.fn(), exchange: vi.fn() },
      },
      { logger: false },
    );
    openApps.push(app);
    const url = "/api/auth/get-session";
    for (const method of ["TRACE", "QUERY"] as const) {
      const response = await app.inject({ method: method as "GET", url });
      expect(response.statusCode, method).toBe(404);
    }
    expect(handle).not.toHaveBeenCalled();
    for (const method of ["GET", "HEAD", "POST"] as const) {
      const response = await app.inject({ method, url });
      expect(response.statusCode, method).toBe(200);
      expect(handle).toHaveBeenLastCalledWith(expect.objectContaining({ method, path: url }));
    }
  });

  it("用户端个性化关闭时已认证请求获得稳定拒绝，未登录仍返回 401", async () => {
    const disabled = async () => {
      throw new UserAppFeatureDisabledError("personalization");
    };
    const { app } = fixture({
      personalizations: {
        getPersonal: disabled,
        updatePersonal: disabled,
        getTeam: disabled,
        updateTeam: disabled,
      },
    });
    const url = "/v1/me/personalization";
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      const response = await app.inject({ url, headers: { authorization: "Bearer token-a" } });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe("FEATURE_DISABLED");
    } finally {
      await app.close();
    }
  });

  it("个人与团队个性化执行版本冲突、作用域和可编辑权限契约", async () => {
    let personal: Awaited<
      ReturnType<NonNullable<ApiDependencies["personalizations"]>["getPersonal"]>
    > = {
      content: "",
      applyToTeamTasks: true,
      version: 0,
    };
    const personalizations: NonNullable<ApiDependencies["personalizations"]> = {
      getPersonal: async () => personal,
      updatePersonal: async (input) => {
        if (input.expectedVersion !== personal.version) return { outcome: "conflict" };
        personal = {
          content: input.content,
          applyToTeamTasks: input.applyToTeamTasks,
          version: personal.version + 1,
        };
        return { outcome: "succeeded", value: personal };
      },
      getTeam: async ({ scope }) => ({
        teamId: scope.tenantId,
        content: "默认 TypeScript",
        version: 2,
        canEdit: true,
      }),
      updateTeam: async (input) =>
        input.expectedVersion === 2
          ? {
              outcome: "succeeded",
              value: {
                teamId: input.scope.tenantId,
                content: input.content,
                version: 3,
                canEdit: true,
              },
            }
          : { outcome: "conflict" },
    };
    const { app, ownerA, state } = fixture({ personalizations });
    openApps.push(app);
    const team = rehydrateTenant(
      {
        id: "tenant_personalization_team",
        kind: "team",
        displayName: "研发团队",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    state.tenants.set(
      key({ tenantId: team.id, userId: ownerA.user.id }, ownerA.user.id),
      teamBundle({
        suffix: "personalization_team_owner",
        tenant: team,
        user: ownerA.user,
        role: "owner",
      }),
    );

    const initial = await app.inject({
      method: "GET",
      url: "/v1/me/personalization",
      headers: { authorization: "Bearer token-a" },
    });
    expect(initial.json().data).toEqual({ content: "", applyToTeamTasks: true, version: 0 });
    const updated = await app.inject({
      method: "PUT",
      url: "/v1/me/personalization",
      headers: { authorization: "Bearer token-a", "content-type": "application/json" },
      payload: { content: "  默认中文\r\n简洁回答  ", applyToTeamTasks: false, expectedVersion: 0 },
    });
    expect(updated.json().data).toMatchObject({
      content: "默认中文\n简洁回答",
      applyToTeamTasks: false,
      version: 1,
    });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/v1/me/personalization",
          headers: { authorization: "Bearer token-a", "content-type": "application/json" },
          payload: { content: "冲突", applyToTeamTasks: true, expectedVersion: 0 },
        })
      ).statusCode,
    ).toBe(409);

    const teamSetting = await app.inject({
      method: "GET",
      url: `/v1/teams/${team.id}/personalization`,
      headers: { authorization: "Bearer token-a", "x-tenant-id": team.id },
    });
    expect(teamSetting.json().data).toMatchObject({
      teamId: team.id,
      content: "默认 TypeScript",
      canEdit: true,
    });
  });

  it("团队关闭时通用对话路由拒绝团队作用域，个人对话仍可读取", async () => {
    let enabled = false;
    const requireEnabled = vi.fn(async () => {
      if (!enabled) throw new UserAppFeatureDisabledError("teams");
    });
    const { app, ownerA, state } = fixture({ teamRuntimeAccess: { requireEnabled } });
    openApps.push(app);
    const team = rehydrateTenant(
      {
        id: "tenant_runtime_gate_team",
        kind: "team",
        displayName: "采购协作",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    state.tenants.set(
      key({ tenantId: team.id, userId: ownerA.user.id }, ownerA.user.id),
      teamBundle({ suffix: "runtime_gate_team", tenant: team, user: ownerA.user, role: "owner" }),
    );
    const list = (selectedTenant?: string) =>
      app.inject({
        url: "/v1/threads",
        headers: {
          authorization: "Bearer token-a",
          ...(selectedTenant === undefined ? {} : { "x-tenant-id": selectedTenant }),
        },
      });
    const closed = await list(team.id);
    expect(closed.statusCode).toBe(403);
    expect(closed.json().error.code).toBe("FEATURE_DISABLED");
    expect((await list()).statusCode).toBe(200);
    expect(requireEnabled).toHaveBeenCalledTimes(1);
    enabled = true;
    expect((await list(team.id)).statusCode).toBe(200);
  });

  it("旧直加返回 404，团队目录、成员读取与管理路由仍可用", async () => {
    let dissolved = false;
    const teamCollaboration: NonNullable<ApiDependencies["teamCollaboration"]> = {
      listForUser: async () => [
        {
          id: tenantId("tenant_product_team"),
          displayName: "产品团队",
          role: "owner",
          joinedAt: baseTime,
        },
      ],
      capabilities: async () => ({
        creation: { canCreate: true },
        limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: null },
      }),
      create: async (input) => ({
        outcome: "succeeded",
        value: {
          id: input.teamId,
          displayName: input.displayName,
          role: "owner",
          joinedAt: input.createdAt,
        },
      }),
      listMembers: async () => [
        {
          membershipId: "membership_product_owner",
          userId: userId("user_owner_a"),
          role: "owner",
          joinedAt: baseTime,
        },
      ],
      changeRole: async ({ targetUserId, role }) => ({
        outcome: "succeeded",
        value: {
          membershipId: "membership_product_member",
          userId: targetUserId,
          role,
          joinedAt: baseTime,
        },
      }),
      removeMember: async () => ({ outcome: "succeeded", value: undefined }),
      rename: async ({ scope, displayName }) => ({
        outcome: "succeeded",
        value: { id: scope.tenantId, displayName, role: "owner", joinedAt: baseTime },
      }),
      leave: async () => ({ outcome: "last_owner" }),
      dissolve: async () => {
        dissolved = true;
        return { outcome: "succeeded", value: undefined };
      },
    };
    const { app, ownerA, state } = fixture({ teamCollaboration });
    openApps.push(app);
    const team = rehydrateTenant(
      {
        id: "tenant_product_team",
        kind: "team",
        displayName: "产品团队",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    const teamOwner = teamBundle({
      suffix: "product_team_owner",
      tenant: team,
      user: ownerA.user,
      role: "owner",
    });
    state.tenants.set(
      key({ tenantId: team.id, userId: ownerA.user.id }, ownerA.user.id),
      teamOwner,
    );
    const capabilities = await app.inject({
      method: "GET",
      url: "/v1/me/team-capabilities",
      headers: { authorization: "Bearer token-a", "x-tenant-id": "tanent_stale_selection" },
    });
    expect(capabilities.statusCode).toBe(200);
    expect(capabilities.headers["cache-control"]).toBe("no-store");
    expect(capabilities.json().data).toEqual({
      creation: { canCreate: true },
      limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: null },
      emailInvitesAvailable: false,
    });
    const headers = { authorization: "Bearer token-a", "x-tenant-id": team.id };
    const rename = await app.inject({
      method: "PATCH",
      url: `/v1/teams/${team.id}`,
      headers,
      payload: { displayName: " 产品与设计 " },
    });
    expect(rename.json().data).toMatchObject({ displayName: "产品与设计" });
    // 团队名称规则由 API 层在调用持久层前执行（去首尾空白后 1–200 个字符），不依赖领域工厂。
    for (const displayName of ["   ", "团".repeat(201)]) {
      const invalidRename = await app.inject({
        method: "PATCH",
        url: `/v1/teams/${team.id}`,
        headers,
        payload: { displayName },
      });
      expect(invalidRename.statusCode).toBe(400);
    }
    const invalidCreate = await app.inject({
      method: "POST",
      url: "/v1/teams",
      headers: {
        authorization: "Bearer token-a",
        "x-tenant-id": ownerA.tenant.id,
        "idempotency-key": "team-name-length-guard",
      },
      payload: { displayName: "团".repeat(201) },
    });
    expect(invalidCreate.statusCode).toBe(400);
    const leave = await app.inject({ method: "POST", url: `/v1/teams/${team.id}/leave`, headers });
    expect(leave.statusCode).toBe(409);
    expect(leave.json().error.code).toBe("TEAM_LAST_OWNER");
    const directAdd = await app.inject({
      method: "POST",
      url: `/v1/teams/${team.id}/members`,
      headers,
      payload: { userId: "user_candidate", role: "member" },
    });
    expect(directAdd.statusCode).toBe(404);

    const directory = await app.inject({
      method: "GET",
      url: "/v1/me/teams",
      headers: { authorization: "Bearer token-a" },
    });
    expect(directory.json().data.items).toHaveLength(1);
    const members = await app.inject({
      method: "GET",
      url: `/v1/teams/${team.id}/members`,
      headers,
    });
    expect(members.statusCode).toBe(200);
    expect(members.json().data.items[0].role).toBe("owner");

    const memberUrl = `/v1/teams/${team.id}/members/user_candidate`;
    const changed = await app.inject({
      method: "PATCH",
      url: memberUrl,
      headers,
      payload: { role: "admin" },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data).toMatchObject({ userId: "user_candidate", role: "admin" });
    const removed = await app.inject({ method: "DELETE", url: memberUrl, headers });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data).toEqual({ removed: true });

    const dissolve = await app.inject({
      method: "DELETE",
      url: `/v1/teams/${team.id}`,
      headers: { authorization: "Bearer token-a", "x-tenant-id": team.id },
    });
    expect(dissolve.json().data).toEqual({ dissolved: true });
    expect(dissolved).toBe(true);
  });

  it.each([
    { publish: false, title: undefined, kind: "branch" },
    { publish: true, title: undefined, kind: "team_publish" },
    { publish: false, title: "自定义 · 分支", kind: "branch" },
  ])("任务分支复制可见消息并保留约定标题 ($kind, $title)", async ({ publish, title, kind }) => {
    const seeded: Array<Parameters<NonNullable<ApiDependencies["threadForks"]>["seed"]>[0]> = [];
    const { app, ownerA, state } = fixture({
      enableThreadContext: true,
      threadContextHasClientToolHistory: true,
      threadForks: {
        seed: async (input) => {
          seeded.push(input);
          return "seeded";
        },
      },
    });
    openApps.push(app);
    const team = rehydrateTenant(
      {
        id: "tenant_fork_team",
        kind: "team",
        displayName: "运营团队",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    state.tenants.set(
      key({ tenantId: team.id, userId: ownerA.user.id }, ownerA.user.id),
      teamBundle({ suffix: "fork_team_owner", tenant: team, user: ownerA.user, role: "owner" }),
    );
    const sourceTitle = "December report";
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "fork-source-thread" },
      payload: { title: sourceTitle },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/forks",
      headers: { authorization: "Bearer token-a", "idempotency-key": "fork-child-thread" },
      payload: { ...(publish ? { targetTeamId: team.id } : {}), title },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({ id: "thread_2", title: title ?? sourceTitle });
    expect(seeded[0]).toMatchObject({
      childThreadId: "thread_2",
      sourceThreadId: "thread_1",
      kind,
      sourceTenantId: ownerA.tenant.id,
      scope: { tenantId: publish ? team.id : ownerA.tenant.id },
      messages: [
        { role: "user", text: "Run A" },
        { role: "assistant", text: "Run A 回复" },
      ],
      hasClientToolHistory: true,
    });
  });

  it("分支对话复制原用户轮次的 requestTime，而公开上下文接口不泄漏时间块", async () => {
    const originalTime = {
      date: "2026-12-20",
      weekday: "Sunday" as const,
      timeZone: "America/Los_Angeles",
    };
    const seeded: Array<Parameters<NonNullable<ApiDependencies["threadForks"]>["seed"]>[0]> = [];
    const seenIncludeFlags: Array<boolean | undefined> = [];
    const { app } = fixture({
      threadContext: {
        listMessages: async ({ includeRequestTime }) => {
          seenIncludeFlags.push(includeRequestTime);
          return {
            outcome: "found",
            items: [
              {
                sequence: 1,
                runId: "run_1",
                role: "user",
                text: "今天几号？",
                ...(includeRequestTime ? { requestTime: originalTime } : {}),
                createdAt: baseTime,
              },
              {
                sequence: 2,
                runId: "run_1",
                role: "assistant",
                text: "今天是 2026-12-20。",
                createdAt: baseTime,
              },
            ],
            hasMore: false,
            hasClientToolHistory: false,
          };
        },
      },
      threadForks: {
        seed: async (input) => {
          seeded.push(input);
          return "seeded";
        },
      },
    });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "fork-date-source" },
      payload: { title: "日期对话" },
    });
    const publicContext = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/context",
      headers: { authorization: "Bearer token-a" },
    });
    expect(publicContext.statusCode).toBe(200);
    expect(seenIncludeFlags[0]).toBeUndefined();
    expect(publicContext.json().data.items[0]).toEqual({
      sequence: 1,
      runId: "run_1",
      role: "user",
      text: "今天几号？",
      createdAt: baseTime,
    });
    expect(JSON.stringify(publicContext.json())).not.toContain("RUNTIME_REQUEST_TIME");

    const forked = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/forks",
      headers: { authorization: "Bearer token-a", "idempotency-key": "fork-date-child" },
      payload: {},
    });
    expect(forked.statusCode).toBe(200);
    expect(seenIncludeFlags[1]).toBe(true);
    expect(JSON.stringify(forked.json())).not.toContain("requestTime");
    expect(seeded[0]?.messages[0]).toMatchObject({
      role: "user",
      text: "今天几号？",
      requestTime: originalTime,
    });
  });

  it.each([
    { enabled: false, status: 403, code: "FEATURE_DISABLED" },
    { enabled: true, status: 500, code: "TRANSACTION_OUTCOME_UNKNOWN" },
  ])("Skill 安装从 PostgreSQL 仓储到 HTTP 边界保留 $code", async ({ enabled, status, code }) => {
    const persistence = createApiPersistenceRuntime({
      connectionString: "postgres://placeholder:placeholder@localhost/fixture",
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM user_app_skill_center_write_gate")) {
        return { rows: [{ enabled }], rowCount: 1 };
      }
      if (sql.includes("FROM memberships")) return { rows: [{}], rowCount: 1 };
      if (sql.includes("SELECT skill.id AS skill_id")) {
        return { rows: [{ skill_id: "skill_review", skill_version: "1.2.3" }], rowCount: 1 };
      }
      if (sql.includes("FROM tenant_skill_installations installation")) {
        return {
          rows: [
            {
              canonical_key: "code-review",
              display_name: "代码审阅",
              publisher: "Cube",
              description: "检查代码变更",
              skill_version: "1.2.3",
              invocation_name: "review",
              status: "enabled",
              version_token: "0",
              installed_at: baseTime,
              updated_at: baseTime,
            },
          ],
          rowCount: 1,
        };
      }
      if (sql === "COMMIT") {
        throw Object.assign(new Error("内部连接诊断"), { code: "ECONNRESET" });
      }
      return { rows: [], rowCount: 0 };
    });
    const connect = vi.spyOn(persistence.identityDatabase, "connect");
    connect.mockResolvedValue({ query, release: vi.fn() } as never);
    const { app } = fixture({ skillCenter: new SkillCenterService(persistence.skillCenter) });
    openApps.push(app);
    try {
      const response = await app.inject({
        method: "PUT",
        url: "/v1/me/skills/code-review",
        headers: { authorization: "Bearer token-a", "idempotency-key": "install-review-0001" },
        payload: { version: "recommended", invocationName: "review" },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json().error).toMatchObject({ code, retryable: false });
      expect(response.body).not.toContain("内部连接诊断");
      const statements = query.mock.calls.map(([sql]) => sql);
      expect(
        statements.filter((sql) => sql.startsWith("INSERT INTO tenant_skill_installations")),
      ).toHaveLength(enabled ? 1 : 0);
      expect(statements.filter((sql) => sql === "COMMIT")).toHaveLength(enabled ? 1 : 0);
      expect(connect).toHaveBeenCalledOnce();
    } finally {
      await persistence.close();
    }
  });

  it("技能中心按当前 Tenant 隔离安装，并以同一幂等键稳定回放", async () => {
    const installations = new Map<string, SkillInstallation>();
    const commands = new Map<
      string,
      { readonly digest: string; readonly item: SkillInstallation }
    >();
    const port: SkillCenterPort = {
      listCatalog: async () => ({
        items: [
          {
            canonicalKey: "code-review",
            displayName: "代码审阅",
            publisher: "Cube",
            description: "按照团队检查清单审阅代码变更",
            recommendedVersion: "1.2.3",
            compatibility: "runtime >= 1",
            securityStatus: "verified",
          },
        ],
      }),
      listInstallations: async ({ context }) => {
        const item = installations.get(context.tenantId);
        return item === undefined ? [] : [item];
      },
      install: async (input) => {
        const commandKey = `${input.context.tenantId}:${input.idempotencyKey}`;
        const previous = commands.get(commandKey);
        if (previous !== undefined) {
          return previous.digest === input.requestDigest
            ? { outcome: "replayed", installation: previous.item }
            : { outcome: "key_conflict" };
        }
        const item: SkillInstallation = {
          canonicalKey: input.canonicalKey,
          displayName: "代码审阅",
          publisher: "Cube",
          description: "按照团队检查清单审阅代码变更",
          skillVersion: "1.2.3",
          invocationName: input.invocationName,
          status: "enabled",
          versionToken: 0,
          installedAt: baseTime,
          updatedAt: baseTime,
        };
        installations.set(input.context.tenantId, item);
        commands.set(commandKey, { digest: input.requestDigest, item });
        return { outcome: "installed", installation: item };
      },
      configure: async () => ({ outcome: "not_found" }),
      uninstall: async () => ({ outcome: "not_found" }),
    };
    const { app } = fixture({ skillCenter: new SkillCenterService(port) });

    const catalog = await app.inject({
      method: "GET",
      url: "/v1/skills",
      headers: { authorization: "Bearer token-a" },
    });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().data.items[0].canonicalKey).toBe("code-review");

    const installRequest = {
      method: "PUT" as const,
      url: "/v1/me/skills/code-review",
      headers: {
        authorization: "Bearer token-a",
        "idempotency-key": "skill-install-http-0001",
      },
      payload: { version: "recommended", invocationName: "review" },
    };
    expect((await app.inject(installRequest)).statusCode).toBe(200);
    expect((await app.inject(installRequest)).statusCode).toBe(200);

    const ownerA = await app.inject({
      method: "GET",
      url: "/v1/me/skills",
      headers: { authorization: "Bearer token-a" },
    });
    const ownerB = await app.inject({
      method: "GET",
      url: "/v1/me/skills",
      headers: { authorization: "Bearer token-b" },
    });
    expect(ownerA.json().data.items).toHaveLength(1);
    expect(ownerB.json().data.items).toEqual([]);

    const conflict = await app.inject({
      ...installRequest,
      payload: { version: "recommended", invocationName: "other-review" },
    });
    expect(conflict.statusCode).toBe(409);
    await app.close();
  });

  it("历史文件云盘默认查询最近六个月，并只为当前个人空间签发下载地址", async () => {
    const file: HistoryFileLibraryFile = {
      threadId: "thread_history",
      taskName: "采购合同审查",
      resourceId: "resource_history",
      versionId: "version_history",
      name: "合同扫描.png",
      entryName: "合同扫描.png",
      path: "/resources/resource_history/version_history/合同扫描.png",
      mediaType: "image/png",
      sizeBytes: 128,
      attachedAt: "2026-08-07T08:00:00.000Z",
      object: {
        tenantId: tenantId("tenant_owner_a"),
        purpose: "workspace",
        sha256: "a".repeat(64),
        size: 128,
        mediaType: "image/png",
        incarnationId: "00000000-0000-4000-8000-000000000001",
        physicalObjectKey: "opaque-history-object",
      },
    };
    const listTaskPage = vi.fn(async (input) =>
      input.tenantId === "tenant_owner_a"
        ? {
            items: [
              {
                threadId: file.threadId,
                name: file.taskName,
                createdAt: "2026-08-07T07:00:00.000Z",
                lastFileAt: file.attachedAt,
                fileCount: 1,
                files: [file],
              },
            ],
            range: {
              ...(input.activeAfter === undefined ? {} : { activeAfter: input.activeAfter }),
              ...(input.activeBefore === undefined ? {} : { activeBefore: input.activeBefore }),
            },
            hasMore: false,
            hasOlder: false,
          }
        : undefined,
    );
    const resolveLibraryFile = vi.fn(async (input) =>
      input.tenantId === "tenant_owner_a" &&
      input.resourceId === file.resourceId &&
      input.versionId === file.versionId
        ? file
        : undefined,
    );
    const presignDownload = vi.fn(async () => "http://127.0.0.1:19000/history-download");
    const { app } = fixture({
      historyFiles: new HistoryFileLibraryService(
        { listTaskPage, resolveLibraryFile },
        () => new Date("2026-08-07T12:00:00.000Z"),
      ),
      historyBlobs: { presignDownload } as unknown as BlobStore,
    });
    openApps.push(app);

    const list = await app.inject({
      method: "GET",
      url: "/v1/me/history-files?q=%E5%90%88%E5%90%8C&limit=8",
      headers: { authorization: "Bearer token-a" },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items[0]).toMatchObject({
      name: "采购合同审查",
      files: [{ resourceId: file.resourceId, entryName: file.entryName }],
    });
    expect(list.json().data.items[0].files[0]).not.toHaveProperty("object");
    expect(listTaskPage).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant_owner_a",
        query: "合同",
        activeAfter: "2026-02-07T12:00:00.000Z",
        limit: 8,
      }),
    );

    const invalidCursor = await app.inject({
      method: "GET",
      url: "/v1/me/history-files?beforeThreadId=thread_cursor",
      headers: { authorization: "Bearer token-a" },
    });
    expect(invalidCursor.statusCode).toBe(400);

    const download = await app.inject({
      method: "GET",
      url: "/v1/me/history-files/resource_history/versions/version_history/download",
      headers: { authorization: "Bearer token-a" },
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers["cache-control"]).toBe("private, no-store");
    expect(download.json().data).toMatchObject({
      url: "http://127.0.0.1:19000/history-download",
      expiresInSeconds: 300,
      file: { resourceId: file.resourceId, versionId: file.versionId },
    });
    expect(presignDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { tenantId: "tenant_owner_a" },
        blob: expect.objectContaining({ purpose: "workspace" }),
        ttlSeconds: 300,
        delivery: "artifact-download",
        downloadName: "合同扫描.png",
      }),
    );

    const preview = await app.inject({
      method: "GET",
      url: "/v1/me/history-files/resource_history/versions/version_history/preview",
      headers: { authorization: "Bearer token-a" },
    });
    expect(preview.statusCode).toBe(200);
    expect(presignDownload).toHaveBeenLastCalledWith(
      expect.objectContaining({
        scope: { tenantId: "tenant_owner_a" },
        ttlSeconds: 300,
        delivery: "inline-preview",
      }),
    );
    expect(presignDownload).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ downloadName: expect.anything() }),
    );
    expect(resolveLibraryFile).toHaveBeenCalledTimes(4);

    const crossTenant = await app.inject({
      method: "GET",
      url: "/v1/me/history-files/resource_history/versions/version_history/download",
      headers: { authorization: "Bearer token-b" },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(presignDownload).toHaveBeenCalledTimes(2);
  });

  it("仅给已受理的当前对话图片签发内联地址，且不依赖云盘路由", async () => {
    const tenant = personalBundle("owner_a").tenant.id;
    const file = {
      resourceId: resourceId("resource_attachment"),
      versionId: resourceVersionId("version_attachment"),
      name: "采购单.png",
      path: "/resources/resource_attachment/version_attachment/采购单.png",
      sizeBytes: 4,
      object: {
        tenantId: tenant,
        purpose: "resource" as const,
        sha256: "a".repeat(64),
        size: 4,
        mediaType: "image/png",
        incarnationId: "incarnation_attachment",
        physicalObjectKey: "resources/attachment",
      },
    };
    let mediaType = "image/png";
    let visible = true;
    const catalog = {
      resolveThreadAttachment: vi.fn<
        NonNullable<
          NonNullable<ApiDependencies["resourceFilesystem"]>["threadAttachments"]
        >["resolveThreadAttachment"]
      >(async (input) =>
        visible &&
        input.context.tenantId === tenant &&
        input.threadId === "thread_attachment" &&
        input.resourceId === file.resourceId &&
        input.versionId === file.versionId
          ? { ...file, mediaType }
          : undefined,
      ),
    };
    const presignDownload = vi.fn(async () => "https://objects.example.test/attachment");
    const { app } = fixture({
      resourceFilesystem: {
        catalog: { list: async () => [], resolve: async () => undefined },
        capabilities: {} as NonNullable<ApiDependencies["resourceFilesystem"]>["capabilities"],
        threadAttachments: catalog,
      },
      historyBlobs: { presignDownload } as unknown as BlobStore,
    });
    openApps.push(app);
    const preview = (thread: string, token = "token-a") =>
      app.inject({
        method: "GET",
        url: `/v1/threads/${thread}/attachments/resource_attachment/versions/version_attachment/preview`,
        headers: { authorization: `Bearer ${token}` },
      });
    const response = await preview("thread_attachment");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json().data).toMatchObject({
      resourceId: file.resourceId,
      versionId: file.versionId,
      url: "https://objects.example.test/attachment",
      expiresInSeconds: 300,
    });
    expect(presignDownload).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: "inline-preview", scope: { tenantId: tenant } }),
    );
    expect((await preview("thread_other")).statusCode).toBe(404);
    expect((await preview("thread_attachment", "token-b")).statusCode).toBe(404);
    mediaType = "image/svg+xml";
    expect((await preview("thread_attachment")).statusCode).toBe(422);
    expect(presignDownload).toHaveBeenCalledTimes(1);
    mediaType = "image/png";
    presignDownload.mockImplementationOnce(async () => {
      visible = false;
      return "https://objects.example.test/no-longer-authorized";
    });
    const denied = await preview("thread_attachment");
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toContain("no-longer-authorized");
  });

  it("团队文件先复制为个人快照；退出后旧副本保留但不能再次读取团队源文件", async () => {
    const sourceTeamId = tenantId("tenant_file_team");
    const sourceFile: HistoryFileLibraryFile = {
      threadId: "thread_team_file",
      taskName: "团队资料",
      resourceId: "resource_team_file",
      versionId: "version_team_file",
      name: "方案.md",
      entryName: "方案.md",
      path: "/resources/resource_team_file/version_team_file/方案.md",
      mediaType: "text/markdown",
      sizeBytes: 4,
      attachedAt: baseTime,
      object: {
        tenantId: sourceTeamId,
        purpose: "resource",
        sha256: "b".repeat(64),
        size: 4,
        mediaType: "text/markdown",
        incarnationId: "00000000-0000-4000-8000-000000000011",
        physicalObjectKey: "opaque-team-file",
      },
    };
    const upload = vi.fn(async () => ({
      resourceId: resourceId("resource_personal_snapshot"),
      versionId: resourceVersionId("version_personal_snapshot"),
      name: sourceFile.name,
      path: "/resources/resource_personal_snapshot/version_personal_snapshot/方案.md",
      mediaType: sourceFile.mediaType,
      sizeBytes: sourceFile.sizeBytes,
    }));
    const { app, ownerA, state } = fixture({
      historyFiles: new HistoryFileLibraryService({
        listTaskPage: async () => undefined,
        resolveLibraryFile: async (input) =>
          input.tenantId === sourceTeamId ? sourceFile : undefined,
      }),
      historyBlobs: {
        getBytes: async () => new TextEncoder().encode("方案"),
      } as unknown as BlobStore,
      resourceUploads: { upload },
    });
    openApps.push(app);
    const team = rehydrateTenant(
      {
        id: sourceTeamId,
        kind: "team",
        displayName: "文件团队",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    state.tenants.set(
      key({ tenantId: sourceTeamId, userId: ownerA.user.id }, ownerA.user.id),
      teamBundle({ suffix: "file_team_owner", tenant: team, user: ownerA.user, role: "owner" }),
    );
    const request = {
      method: "POST" as const,
      url: "/v1/me/team-files/import",
      headers: {
        authorization: "Bearer token-a",
        "idempotency-key": "team-file-import-0001",
      },
      payload: {
        sourceTeamId,
        resourceId: sourceFile.resourceId,
        versionId: sourceFile.versionId,
      },
    };
    const imported = await app.inject(request);
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data.resourceId).toBe("resource_personal_snapshot");
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({
        context: { tenantId: ownerA.tenant.id, userId: ownerA.user.id },
        name: sourceFile.name,
      }),
    );

    state.revokeMembership({ tenantId: sourceTeamId, userId: ownerA.user.id });
    const afterExit = await app.inject({
      ...request,
      headers: { ...request.headers, "idempotency-key": "team-file-import-0002" },
    });
    expect(afterExit.statusCode).toBe(404);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("按 Run 列出模型轮次与 HTTP 尝试，且诊断响应禁止缓存与嗅探", async () => {
    const { app } = fixture({ enableModelWireTrace: true });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces?limit=200",
      headers: { authorization: "Bearer token-a", cookie: "secret-cookie-canary" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store, no-cache, must-revalidate");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers.pragma).toBe("no-cache");
    expect(response.json().data).toMatchObject({
      hasMore: false,
      items: [
        {
          attemptId: "attempt_1",
          modelTurn: 1,
          transportAttempt: 0,
          part: "response",
          captureStatus: "complete",
          persistenceStatus: "stored",
          httpStatus: 200,
          bodyAvailable: true,
        },
      ],
    });
    expect(response.json().data.nextCursor).toBeTypeOf("string");
    expect(response.body).not.toContain("secret-cookie-canary");
    expect(response.body).not.toContain("authorization");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads/thread_1/runs/run_1/model-wire-traces?limit=501",
          headers: { authorization: "Bearer token-a" },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("模型网络诊断列表用绑定 Run scope 的游标继续读取后续页", async () => {
    const { app } = fixture({ enableModelWireTrace: true, modelWireTracePaginated: true });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const first = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces?limit=1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ hasMore: true, items: [{ modelTurn: 1 }] });
    const nextCursor = first.json().data.nextCursor as string;
    const second = await app.inject({
      method: "GET",
      url: `/v1/threads/thread_1/runs/run_1/model-wire-traces?limit=1&cursor=${encodeURIComponent(nextCursor)}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().data).toMatchObject({ hasMore: false, items: [{ modelTurn: 2 }] });
    expect(second.json().data.nextCursor).toBeTypeOf("string");

    const wrongRun = await app.inject({
      method: "GET",
      url: `/v1/threads/thread_1/runs/run_1/model-wire-traces?cursor=${encodeURIComponent(`${nextCursor}x`)}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(wrongRun.statusCode).toBe(400);
  });

  it("逐字节交付原始响应正文，不解析、不改写且不返回对象存储 URL", async () => {
    const raw = new Uint8Array([100, 97, 116, 97, 58, 32, 123, 125, 13, 10, 13, 10, 0, 255]);
    const { app, modelWireTraceStats } = fixture({
      enableModelWireTrace: true,
      modelWireTraceBytes: raw,
    });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_1/1/0/response/body",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/octet-stream");
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(new Uint8Array(response.rawPayload)).toEqual(raw);
    expect(response.headers.location).toBeUndefined();
    expect(response.body).not.toContain("physical_object_key");
    expect(modelWireTraceStats.blobReads()).toBe(1);
    expect(modelWireTraceStats.authorizationReads()).toBe(2);
  });

  it("原始请求即使截断也作为八位字节交付，不声称是可解析 JSON", async () => {
    const requestBytes = new TextEncoder().encode('{"model":"test","messages":[');
    const seed = fixture({ enableModelWireTrace: true, modelWireTraceBytes: requestBytes });
    await seed.app.close();
    const requestBody: ModelWireTraceBody = {
      metadata: {
        ...seed.defaultModelWireTraceBody.metadata,
        modelTurn: 2,
        part: "request",
        captureStatus: "truncated",
      },
      blob: seed.defaultModelWireTraceBody.blob,
    };
    const { app } = fixture({
      enableModelWireTrace: true,
      modelWireTraceBytes: requestBytes,
      modelWireTraceBody: requestBody,
    });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_1/2/0/request/body",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/octet-stream");
    expect(new Uint8Array(response.rawPayload)).toEqual(requestBytes);
  });

  it("跨租户、跨 Thread/Run 与猜测 Attempt 均统一为 404", async () => {
    const { app } = fixture({ enableModelWireTrace: true });
    openApps.push(app);
    await createModelWireTraceRun(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        authorization: "Bearer token-a",
        "idempotency-key": "model-wire-thread-0002",
      },
      payload: { title: "其他 Thread" },
    });
    const urls = [
      "/v1/threads/thread_2/runs/run_1/model-wire-traces",
      "/v1/threads/thread_1/runs/run_999/model-wire-traces",
      "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_guessed/1/0/response/body",
    ];
    for (const url of urls) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(404);
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    }
    const crossTenant = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces",
      headers: { authorization: "Bearer token-b" },
    });
    expect(crossTenant.statusCode).toBe(404);
  });

  it.each(["purpose", "sha", "size", "state", "incarnation"] as const)(
    "诊断 Blob 的 %s 形状异常时拒绝读取正文",
    async (drift) => {
      const seed = fixture({ enableModelWireTrace: true });
      await seed.app.close();
      const base = seed.defaultModelWireTraceBody;
      const invalid = {
        ...base,
        ...(drift === "state" ? { metadata: { ...base.metadata, bodyAvailable: false } } : {}),
        blob: {
          ...base.blob,
          ...(drift === "purpose" ? { purpose: "preview" as const } : {}),
          ...(drift === "sha" ? { sha256: "b".repeat(64) } : {}),
          ...(drift === "size" ? { size: base.blob.size + 1 } : {}),
          ...(drift === "incarnation" ? { incarnationId: "not-a-uuid" } : {}),
        },
      } as ModelWireTraceBody;
      const { app, modelWireTraceStats } = fixture({
        enableModelWireTrace: true,
        modelWireTraceBody: invalid,
      });
      openApps.push(app);
      await createModelWireTraceRun(app);
      const response = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_1/1/0/response/body",
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(404);
      expect(modelWireTraceStats.blobReads()).toBe(0);
    },
  );

  it.each(["expired-or-revoked", "identity-drift"] as const)(
    "对象读取后的二次授权遇到 %s 时不返回正文",
    async (failure) => {
      const seed = fixture({ enableModelWireTrace: true });
      await seed.app.close();
      const confirmation = {
        ...seed.defaultModelWireTraceBody,
        metadata: {
          ...seed.defaultModelWireTraceBody.metadata,
          expiresAt: "2099-08-02T08:00:01.000Z",
        },
      };
      const { app, modelWireTraceStats } = fixture({
        enableModelWireTrace: true,
        ...(failure === "expired-or-revoked"
          ? { modelWireTraceConfirmationMissing: true }
          : { modelWireTraceConfirmationBody: confirmation }),
      });
      openApps.push(app);
      await createModelWireTraceRun(app);
      const response = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_1/1/0/response/body",
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(404);
      expect(modelWireTraceStats.blobReads()).toBe(1);
      expect(response.body).not.toContain(seed.defaultModelWireTraceBody.blob.physicalObjectKey);
    },
  );

  it("对象内容完整性校验失败时不返回篡改正文或内部存储身份", async () => {
    const { app } = fixture({
      enableModelWireTrace: true,
      modelWireTraceBlobFailure: new BlobStoreError(
        "BLOB_INTEGRITY_MISMATCH",
        "storage-key-canary",
      ),
    });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_1/1/0/response/body",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("storage-key-canary");
    expect(response.body).not.toContain("agent-worker/");
    expect(response.headers.location).toBeUndefined();
  });

  it("提交结果未知返回不可自动重试的 500 明确错误", async () => {
    const { app } = fixture({
      enableModelWireTrace: true,
      modelWireTraceListFailure: async () => {
        const client = {
          query: vi.fn(async (sql: string) => {
            if (sql === "COMMIT") throw new Error("连接在 COMMIT 后断开");
            return { rows: [], rowCount: 0 };
          }),
          release: vi.fn(),
        };
        const pool = { connect: vi.fn(async () => client) } as never;
        try {
          await withTenantTransaction(pool, { tenantId: "tenant_1" }, async () => undefined);
        } catch (error) {
          expect(error).toBeInstanceOf(TransactionCommitUnknownError);
          throw error;
        }
        throw new Error("预期事务提交结果未知");
      },
    });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toMatchObject({
      code: "TRANSACTION_OUTCOME_UNKNOWN",
      message: "写入结果未知，请先查询操作结果；不要自动重试。",
      retryable: false,
    });
    expect(response.body).not.toContain("不得泄漏");
  });

  it("诊断迁移缺失等只读依赖故障失败关闭为脱敏 503，不影响其他 API 契约", async () => {
    const { app } = fixture({
      enableModelWireTrace: true,
      modelWireTraceListFailure: new PersistenceError(
        "UNAVAILABLE",
        "relation model_wire_trace_records does not exist",
      ),
    });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatchObject({
      code: "DEPENDENCY_UNAVAILABLE",
      retryable: true,
    });
    expect(response.body).not.toContain("model_wire_trace_records");
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads/thread_1/runs/run_1",
          headers: { authorization: "Bearer token-a" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("即使 BlobStore 适配器错误返回篡改字节，API 仍执行防御性摘要复核", async () => {
    const { app } = fixture({
      enableModelWireTrace: true,
      modelWireTraceReturnedBytes: new TextEncoder().encode("tampered-provider-body"),
    });
    openApps.push(app);
    await createModelWireTraceRun(app);
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/model-wire-traces/attempt_1/1/0/response/body",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("tampered-provider-body");
  });

  it("按稳定最新快照顺序读取 Thread 的 Run，并对无权 Thread 失败关闭", async () => {
    const { app } = fixture();
    openApps.push(app);
    for (const suffix of ["one", "two", "three"] as const) {
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": `thread-latest-${suffix}-0001`,
        },
        payload: { title: "最新 Run" },
      });
      await app.inject({
        method: "POST",
        url: `/v1/threads/thread_${suffix === "one" ? 1 : suffix === "two" ? 2 : 3}/runs`,
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": `run-latest-${suffix}-0001`,
        },
        payload: { input: "恢复运行" },
      });
    }
    // 再在同一 Thread 创建一条 Run，较新的 updatedAt 应优先；limit 仅截取同一快照的最近窗口。
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-latest-four-0001" },
      payload: { input: "同线程新运行" },
    });
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs?limit=1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.items.map((run: { id: string }) => run.id)).toEqual(["run_4"]);
    const forbidden = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs?limit=1",
      headers: { authorization: "Bearer token-b" },
    });
    expect(forbidden.statusCode).toBe(404);
  });

  it("Run 列表和详情只公开 Run 状态", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-recovery-0001" },
      payload: { title: "恢复状态错位" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-recovery-0001" },
      payload: { input: "触发恢复状态" },
    });
    const storedEntry = [...state.runs.entries()][0];
    if (storedEntry === undefined) throw new Error("恢复投影测试缺少 Run");
    const [storedKey, stored] = storedEntry;
    state.runs.set(storedKey, {
      entity: transitionRun(stored.entity, "running", baseTime),
      version: stored.version + 1n,
    });

    const [single, latest] = await Promise.all([
      app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1",
        headers: { authorization: "Bearer token-a" },
      }),
      app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs?limit=1",
        headers: { authorization: "Bearer token-a" },
      }),
    ]);
    expect(single.statusCode).toBe(200);
    expect(single.json().data).toMatchObject({ status: "running" });
    expect(single.json().data).not.toHaveProperty("executionStatus");
    expect(latest.json().data.items[0]).toEqual(single.json().data);

    const cancelled = await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1/runs/run_1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(cancelled.json().data).toMatchObject({ status: "cancelled" });
    expect(cancelled.json().data).not.toHaveProperty("executionStatus");
  });

  it("Run 事件按 sequence 增量读取，并维持 Thread/租户边界", async () => {
    const { app, state } = fixture({ enableExperience: true });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-events-0001" },
      payload: { title: "事件任务" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-events-0001" },
      payload: { input: "生成事件" },
    });
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/events?after=1&limit=10",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      attemptId: "attempt_1",
      items: [
        {
          eventId: "attempt_1-2",
          sequence: 2,
          kind: "agent_event",
          type: "message.delta",
        },
        {
          eventId: "attempt_1-3",
          sequence: 3,
          kind: "agent_event",
          type: "thinking.started",
        },
        {
          eventId: "attempt_1-4",
          sequence: 4,
          kind: "agent_event",
          type: "thinking.delta",
        },
        {
          eventId: "attempt_1-5",
          sequence: 5,
          kind: "agent_event",
          type: "thinking.completed",
        },
        {
          eventId: "attempt_1-6",
          sequence: 6,
          kind: "agent_event",
          type: "todo.updated",
          payload: {
            snapshot: {
              version: 1,
              todos: [{ id: "first", content: "第一步", status: "pending" }],
            },
          },
        },
        {
          eventId: "attempt_1-7",
          sequence: 7,
          kind: "agent_event",
          type: "runtime.notice",
          payload: {
            code: "PROVIDER",
            message: "模型服务调用失败，本次任务未能完成，请稍后重试。",
            source: "terminal_fallback",
          },
        },
        {
          eventId: "attempt_1-8",
          sequence: 8,
          kind: "agent_event",
          type: "final_answer.committed",
          payload: { callId: "call-final" },
        },
        { sequence: 9, type: "tool.arguments.preview", payload: { text: "先核对数据。" } },
        {
          sequence: 10,
          type: "milestone.recorded",
          payload: { id: "ms_1", text: "数据已核对。" },
        },
        {
          sequence: 11,
          type: "tool.completed",
          payload: {
            name: "http__lookup",
            callId: "lookup",
            isError: true,
            failure: { code: "EXTERNAL_TOOL_REJECTED", message: "请求被拒绝", httpStatus: 422 },
          },
        },
      ],
    });
    const initial = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/events?after=-1&limit=10",
      headers: { authorization: "Bearer token-a" },
    });
    expect(initial.json().data.items[0]).toMatchObject({
      kind: "attempt_state_changed",
      type: "attempt_state_changed",
    });
    const otherTenant = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/events",
      headers: { authorization: "Bearer token-b" },
    });
    expect(otherTenant.statusCode).toBe(404);
    expect(state.runs).toHaveLength(1);
  });

  it("实时事件流补读后显式完成，并保留鉴权、游标和租户边界", async () => {
    const { app } = fixture({ isolated: true, enableExperience: true });
    openApps.push(app);
    const errors: Error[] = [];
    app.addHook("onError", async (_request, _reply, error) => {
      errors.push(error);
    });
    await createModelWireTraceRun(app);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads/thread_1/runs/run_1/events/stream",
          headers: { authorization: "Bearer token-a", "last-event-id": "bad.attempt-4" },
        })
      ).statusCode,
    ).toBe(400);
    errors.length = 0;
    await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1/runs/run_1",
      headers: { authorization: "Bearer token-a" },
    });
    const url = "/v1/threads/thread_1/runs/run_1/events/stream?after=7&attemptId=attempt_1";
    const response = await app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer token-a", "last-event-id": "attempt_1-7" },
    });
    expect(errors).toEqual([]);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(response.headers["x-accel-buffering"]).toBe("no");
    expect(response.body).toContain('"sequence":8');
    expect(response.body).toContain('"httpStatus":422');
    expect(response.body).toContain('"isError":true');
    expect(response.body).not.toContain('"sequence":7');
    expect(response.body).toContain('event: end\ndata: {"reason":"settled"}');
    expect(response.body).toContain("id: attempt_1-11\nevent: run-events");
    const fromStart = await app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer token-a", "last-event-id": "attempt_1-start" },
    });
    expect(fromStart.statusCode).toBe(200);
    expect(fromStart.body).toContain('"sequence":7');
    const alreadyRead = await app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer token-a", "last-event-id": "attempt_1-11" },
    });
    expect(alreadyRead.statusCode).toBe(200);
    expect(alreadyRead.body).toContain("id: attempt_1-11\nevent: run-events");
    expect(alreadyRead.body).toContain('"items":[]');
    expect(
      (await app.inject({ method: "GET", url, headers: { authorization: "Bearer token-b" } }))
        .statusCode,
    ).toBe(404);
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: url.replace("after=7", "after=-2"),
          headers: { authorization: "Bearer token-a" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url,
          headers: { authorization: "Bearer token-a", "last-event-id": "invalid" },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("SSE 在 waiting 结束帧前交付可提交的 requires_action", async () => {
    const base = fixture({ enableExperience: true });
    openApps.push(base.app);
    const experience = base.dependencies.experience;
    if (!experience) throw new Error("缺少事件夹具");
    const payload = {
      callId: "lookup",
      toolName: "client_lookup",
      arguments: { key: "sample" },
      deadline: baseTime,
    };
    const app = createApiApp(
      {
        ...base.dependencies,
        experience: {
          ...experience,
          listEvents: async () => ({
            outcome: "found",
            attemptId: "attempt_1",
            hasMore: false,
            events: [{ sequence: 1, kind: "run_waiting", payload, occurredAt: baseTime }],
          }),
        },
      },
      { logger: false },
    );
    openApps.push(app);
    await createModelWireTraceRun(app);
    const entry = [...base.state.runs.entries()][0];
    if (!entry) throw new Error("缺少 Run");
    const [key, stored] = entry;
    base.state.runs.set(key, {
      ...stored,
      entity: transitionRun(transitionRun(stored.entity, "running", baseTime), "waiting", baseTime),
    });
    const stream = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/events/stream",
      headers: { authorization: "Bearer token-a" },
    });
    expect(stream.statusCode).toBe(200);
    expect(stream.body).toContain('"type":"requires_action"');
    expect(stream.body).toContain('"callId":"lookup"');
    expect(stream.body).toContain("event: end");
  });

  it("真实 HTTP 在 Run 结束前交付增量，撤销身份后停止推送并清理订阅", async () => {
    const base = fixture({ enableExperience: true });
    openApps.push(base.app);
    const experience = base.dependencies.experience;
    if (experience === undefined) throw new Error("缺少事件夹具");
    let wake: (() => void) | undefined;
    let lastSequence = 0;
    const unwatch = vi.fn();
    const app = createApiApp(
      {
        ...base.dependencies,
        experience: {
          ...experience,
          watchEvents: (_input, callback) => {
            wake = callback;
            return unwatch;
          },
          listEvents: async ({ after }) => ({
            outcome: "found",
            attemptId: "attempt_live",
            hasMore: false,
            events: Array.from({ length: lastSequence + 1 }, (_, sequence) => ({
              sequence,
              kind: "agent_event",
              payload: { type: "message.delta", delta: `实时文字${sequence}` },
              occurredAt: baseTime,
            })).filter((event) => event.sequence > after),
          }),
        },
      },
      { logger: false },
    );
    openApps.push(app);
    await createModelWireTraceRun(app);
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const controller = new AbortController();
    const response = await fetch(`${origin}/v1/threads/thread_1/runs/run_1/events/stream`, {
      headers: { authorization: "Bearer token-a" },
      signal: controller.signal,
    });
    if (response.body === null) throw new Error("缺少实时响应正文");
    const frames = createSseFrameReader(response.body);
    try {
      expect(await frames.nextFrame()).toContain("实时文字0");
      lastSequence = 1;
      wake?.();
      expect(await frames.nextFrame()).toContain("实时文字1");
      base.state.principals.delete("Bearer token-a");
      lastSequence = 2;
      wake?.();
      // 撤权后流必须干净结束，且不得再推送撤权之后产生的事件。
      const tail = await frames.drainUntilEnd();
      expect(tail).not.toContain("实时文字2");
      expect(unwatch).toHaveBeenCalledOnce();
    } finally {
      controller.abort();
      await frames.cancel();
    }
  });

  it("已装配 Context 返回跨 Run 对话，资源缺失与未注册路由可区分", async () => {
    const enabled = fixture({ enableThreadContext: true, enableThreadContinuity: true });
    openApps.push(enabled.app);
    await enabled.app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-context-0001" },
      payload: { title: "上下文任务" },
    });
    const response = await enabled.app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/context?after=0&limit=100",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.items.map((item: { text: string }) => item.text)).toEqual([
      "Run A",
      "Run A 回复",
    ]);
    expect(response.json().data.items[1]).toMatchObject({ phase: "final_answer" });
    expect(response.json().data.items[0].attachments).toBeUndefined();
    expect(response.json().data.items[0]).not.toHaveProperty("requestTime");
    expect(JSON.stringify(response.json().data.items)).not.toContain("RUNTIME_REQUEST_TIME");
    const crossTenant = await enabled.app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/context",
      headers: { authorization: "Bearer token-b" },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.headers["x-hoox-thread-resource-missing"]).toBe("1");
    const continuity = await enabled.app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/continuity",
      headers: { authorization: "Bearer token-a" },
    });
    expect(continuity.statusCode).toBe(200);
    expect(continuity.json().data).toEqual({
      queueDepth: 2,
      contextSequence: 9,
      compactionWindow: 1,
      sandboxState: "resuming",
    });
    const unreadableContinuity = await enabled.app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/continuity",
      headers: { authorization: "Bearer token-b" },
    });
    expect(unreadableContinuity.statusCode).toBe(404);
    expect(unreadableContinuity.headers["x-hoox-thread-resource-missing"]).toBe("1");

    const disabled = fixture();
    openApps.push(disabled.app);
    const missingRoute = await disabled.app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/context",
      headers: { authorization: "Bearer token-a" },
    });
    expect(missingRoute.statusCode).toBe(404);
    expect(missingRoute.json().error).toEqual(crossTenant.json().error);
    expect(missingRoute.headers["x-hoox-thread-resource-missing"]).toBeUndefined();
    expect(
      (
        await disabled.app.inject({
          method: "GET",
          url: "/v1/threads/thread_1/continuity",
          headers: { authorization: "Bearer token-a" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("Thread 对话投影保留消息附件元数据并隐藏模型文件事实", async () => {
    const resourceAttachments = {
      resolve: vi.fn(async () => [
        {
          resourceId: resourceId("resource_sunflower"),
          versionId: resourceVersionId("version_sunflower"),
          name: "向日葵.png",
          path: "/resources/resource_sunflower/version_sunflower/向日葵.png",
          mediaType: "image/png",
          sizeBytes: 940,
        },
      ]),
    };
    const projected =
      '这是啥东西\n\n# 用户在本轮提供的文件\n- {"文件名":"向日葵.png","文件地址":"/resources/resource_sunflower/version_sunflower/向日葵.png"}';
    const enabled = fixture({
      enableThreadContext: true,
      threadContextUserText: projected,
      resourceAttachments,
    });
    openApps.push(enabled.app);
    await enabled.app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-context-file" },
      payload: { title: "图片上下文" },
    });

    const response = await enabled.app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/context",
      headers: { authorization: "Bearer token-a" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.items[0]).toMatchObject({
      role: "user",
      text: "这是啥东西",
      attachments: [
        {
          resourceId: "resource_sunflower",
          versionId: "version_sunflower",
          name: "向日葵.png",
          mediaType: "image/png",
          sizeBytes: 940,
        },
      ],
    });
    expect(resourceAttachments.resolve).toHaveBeenCalledWith({
      context: { tenantId: "tenant_owner_a", userId: "user_owner_a" },
      attachments: [
        {
          resourceId: "resource_sunflower",
          versionId: "version_sunflower",
        },
      ],
    });
  });

  it.each([undefined, "authorizationRevision", "resourceVersionId"] as const)(
    "原文件读取入口返回惰性二进制并在权限或版本漂移时拒绝：%s",
    async (drift) => {
      const bytes = new TextEncoder().encode("<script>parent.pwned=true</script>");
      const { app, presignInputs } = fixture({
        enableExperience: true,
        includeArtifact: true,
        artifactSizeBytes: bytes.length,
        blobBytes: bytes,
        ...(drift ? { confirmationDrift: drift } : {}),
      });
      openApps.push(app);
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a", "idempotency-key": "content-thread" },
        payload: { title: "预览" },
      });
      await app.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs",
        headers: { authorization: "Bearer token-a", "idempotency-key": "content-run" },
        payload: { input: "生成文件" },
      });
      const response = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/content",
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(drift ? 404 : 200);
      if (!drift) {
        expect(response.headers["content-type"]).toBe("application/octet-stream");
        expect(response.headers["x-resource-version-id"]).toBe("resource_version_1");
        expect(response.headers["content-disposition"]).toBe("attachment");
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.rawPayload).toEqual(Buffer.from(bytes));
      }
      expect(presignInputs).toHaveLength(0);
      const denied = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/content",
        headers: { authorization: "Bearer token-b" },
      });
      expect(denied.statusCode).toBe(404);
    },
  );

  it("选区引用校验原文件版本并将原文件加入模型附件，客户端文件名不能覆盖权威名称", async () => {
    const resolve = vi.fn(
      async (
        input: Parameters<NonNullable<ApiDependencies["resourceAttachments"]>["resolve"]>[0],
      ) =>
        input.attachments.map((item) => ({
          ...item,
          name: "交付说明.txt",
          path: `/resources/${item.resourceId}/${item.versionId}/original.txt`,
          mediaType: "text/plain",
          sizeBytes: 42,
        })),
    );
    const { app, state } = fixture({
      enableExperience: true,
      includeArtifact: true,
      resourceAttachments: { resolve },
    });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "reference-thread" },
      payload: { title: "引用" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "reference-run" },
      payload: { input: "生成文件" },
    });
    const reference = {
      source: {
        threadId: "thread_1",
        runId: "run_1",
        artifactId: "artifact_1",
        versionId: "resource_version_1",
        name: "伪造名称",
      },
      selection: { kind: "text", quote: "说明", start: 0, end: 2 },
    };
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "reference-input" },
      payload: { input: "精简这段", mode: "follow_up", fileReferences: [reference] },
    });
    expect(response.statusCode).toBe(200);
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [{ resourceId: "resource_original", versionId: "resource_version_1" }],
      }),
    );
    expect(state.submittedInputTexts.at(-1)).toContain('"name":"交付说明.txt"');
    expect(state.submittedInputTexts.at(-1)).toContain(
      "/resources/resource_original/resource_version_1/original.txt",
    );
    const wrongVersion = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "reference-wrong-version" },
      payload: {
        input: "修改",
        mode: "follow_up",
        fileReferences: [
          { ...reference, source: { ...reference.source, versionId: "other_version" } },
        ],
      },
    });
    expect(wrongVersion.statusCode).toBe(404);
    const badRegion = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "reference-bad-region" },
      payload: {
        input: "修改",
        mode: "follow_up",
        fileReferences: [
          {
            ...reference,
            selection: {
              kind: "region",
              page: 1,
              x: 0.9,
              y: 0,
              width: 0.3,
              height: 1,
              viewportWidth: 100,
              viewportHeight: 100,
            },
          },
        ],
      },
    });
    expect(badRegion.statusCode).toBe(400);
  });

  it("UTF-8 纯文本预览经 API 返回安全文本而不暴露 S3 URL", async () => {
    const payload = "<script>window.pwned=true</script>";
    const { app, presignInputs } = fixture({
      enableExperience: true,
      includeArtifact: true,
      artifactMediaType: "text/plain; charset=utf-8",
      artifactSizeBytes: new TextEncoder().encode(payload).byteLength,
      blobBytes: new TextEncoder().encode(payload),
    });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-artifacts-0001" },
      payload: { title: "交付物任务" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-artifacts-0001" },
      payload: { input: "生成交付物" },
    });
    const list = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/artifacts",
      headers: { authorization: "Bearer token-a" },
    });
    expect(list.json().data.items).toHaveLength(1);
    const preview = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/preview",
      headers: { authorization: "Bearer token-a" },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["content-type"]).toContain("application/json");
    expect(preview.headers["cache-control"]).toBe("no-store");
    expect(preview.headers.pragma).toBe("no-cache");
    expect(preview.headers["x-content-type-options"]).toBe("nosniff");
    expect(preview.json().data).toEqual(
      expect.objectContaining({ disposition: "preview", text: payload }),
    );
    expect(preview.json().data.url).toBeUndefined();
    expect(presignInputs).toHaveLength(0);
    const download = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/download",
      headers: { authorization: "Bearer token-a" },
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers["cache-control"]).toBe("no-store");
    expect(download.headers.pragma).toBe("no-cache");
    expect(download.headers["x-content-type-options"]).toBe("nosniff");
    expect(presignInputs).toContainEqual(
      expect.objectContaining({ delivery: "artifact-download", downloadName: "交付说明.txt" }),
    );
    const wrongRun = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_2/artifacts/artifact_1/download",
      headers: { authorization: "Bearer token-a" },
    });
    expect(wrongRun.statusCode).toBe(404);
  });

  it("PNG 预览仍签发 inline URL", async () => {
    const { app, presignInputs } = fixture({
      enableExperience: true,
      includeArtifact: true,
      artifactMediaType: "image/png",
    });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "image-preview-thread" },
      payload: { title: "二进制预览" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "image-preview-run" },
      payload: { input: "预览图片" },
    });
    const preview = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/preview",
      headers: { authorization: "Bearer token-a" },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data).toMatchObject({
      disposition: "preview",
      url: "http://127.0.0.1:19000/short-lived-download",
    });
    expect(presignInputs).toContainEqual(expect.objectContaining({ delivery: "inline-preview" }));
  });

  it.each(artifactConfirmationDrifts)(
    "Artifact 签名后 %s 字段漂移时不返回 URL",
    async (confirmationDrift) => {
      const { app } = fixture({
        enableExperience: true,
        includeArtifact: true,
        confirmationDrift,
      });
      openApps.push(app);
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": `artifact-${confirmationDrift}-thread`,
        },
        payload: { title: "交付物竞态" },
      });
      await app.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": `artifact-${confirmationDrift}-run`,
        },
        payload: { input: "生成交付物" },
      });
      const response = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/download",
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain("short-lived-download");
    },
  );

  it("BlobStore 失败映射为稳定 503 且不泄漏内部消息", async () => {
    const { app } = fixture({
      enableExperience: true,
      includeArtifact: true,
      blobFailure: new BlobStoreError("BLOB_PROVIDER_ERROR", "credential-canary"),
    });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "blob-error-thread" },
      payload: { title: "对象存储失败" },
    });
    await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "blob-error-run" },
      payload: { input: "生成交付物" },
    });
    const response = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/download",
      headers: { authorization: "Bearer token-a" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect(response.body).not.toContain("credential-canary");
  });

  it.each(["text/html", "image/svg+xml", "application/xml"])(
    "主动内容 %s 不能 inline 预览，但仍可 attachment 下载",
    async (artifactMediaType) => {
      const { app } = fixture({ enableExperience: true, includeArtifact: true, artifactMediaType });
      openApps.push(app);
      const mediaKey = artifactMediaType.replace(/[^A-Za-z0-9]/gu, "-");
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": `media-thread-${mediaKey}`,
        },
        payload: { title: "媒体类型边界" },
      });
      await app.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs",
        headers: {
          authorization: "Bearer token-a",
          "idempotency-key": `media-run-${mediaKey}`,
        },
        payload: { input: "生成交付物" },
      });
      const preview = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/preview",
        headers: { authorization: "Bearer token-a" },
      });
      expect(preview.statusCode).toBe(422);
      expect(preview.json().error.code).toBe("INVALID_STATE");
      const download = await app.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/download",
        headers: { authorization: "Bearer token-a" },
      });
      expect(download.statusCode).toBe(200);
      expect(download.json().data.disposition).toBe("download");
    },
  );

  it.each([
    ["无扩展名", "text/plain", 200],
    ["无扩展名", 'text/markdown; charset="UTF-8"', 200],
    ["无扩展名", "text/csv; charset=utf-8; header=present", 200],
    ["无扩展名", "text/tab-separated-values", 200],
    ["无扩展名", "application/json", 200],
    ["无扩展名", "application/json; charset=utf-8", 200],
    ["历史交付物.MD", "application/octet-stream", 200],
    ["历史交付物.markdown", "application/octet-stream", 200],
    ["其他文件.bin", "application/octet-stream", 422],
    ["交付物.xlsx", "application/octet-stream", 422],
    ["伪装成 Markdown.md", "text/html", 422],
    ["交付物.md", 'text/plain; charset="us-ascii"', 422],
    ["交付物.csv", "text/csv; charset=iso-8859-1", 422],
    ["交付物.json", "application/json; charset=windows-1252", 422],
    ["交付物.txt", "text/plain; charset=utf-8; charset=utf-7", 422],
  ] as const)(
    "文本交付物 %s (%s) 预览返回 %s",
    async (artifactName, artifactMediaType, statusCode) => {
      const payload = "城市,营收\n上海,42\n";
      const blobBytes = new TextEncoder().encode(payload);
      const { app, presignInputs } = fixture({
        enableExperience: true,
        includeArtifact: true,
        artifactName,
        artifactMediaType,
        blobBytes,
        artifactSizeBytes: blobBytes.byteLength,
      });
      openApps.push(app);
      const auth = { authorization: "Bearer token-a" };
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { ...auth, "idempotency-key": "text-media-thread" },
        payload: { title: "文本媒体类型" },
      });
      await app.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs",
        headers: { ...auth, "idempotency-key": "text-media-run" },
        payload: { input: "生成交付物" },
      });
      const artifactUrl = "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1";
      const preview = await app.inject({ url: `${artifactUrl}/preview`, headers: auth });
      expect(preview.statusCode).toBe(statusCode);
      expect(presignInputs).toHaveLength(0);
      if (statusCode === 200) {
        expect(preview.json().data).toMatchObject({
          text: payload,
          artifact: { name: artifactName, mediaType: artifactMediaType },
        });
        const content = await app.inject({ url: `${artifactUrl}/content`, headers: auth });
        expect(content.statusCode).toBe(200);
        expect(content.body).toBe(payload);
      }
    },
  );

  it("过大或非 UTF-8 的纯文本预览失败关闭", async () => {
    const tooLarge = fixture({
      enableExperience: true,
      includeArtifact: true,
      artifactSizeBytes: 1_024 * 1_024 + 1,
    });
    openApps.push(tooLarge.app);
    const invalidUtf8 = fixture({
      enableExperience: true,
      includeArtifact: true,
      artifactSizeBytes: 1,
      blobBytes: new Uint8Array([0xff]),
    });
    openApps.push(invalidUtf8.app);
    for (const [suffix, target] of [
      ["oversize", tooLarge.app],
      ["utf8", invalidUtf8.app],
    ] as const) {
      await target.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a", "idempotency-key": `text-fail-${suffix}` },
        payload: { title: "文本失败关闭" },
      });
      await target.inject({
        method: "POST",
        url: "/v1/threads/thread_1/runs",
        headers: { authorization: "Bearer token-a", "idempotency-key": `text-fail-run-${suffix}` },
        payload: { input: "预览文本" },
      });
      const response = await target.inject({
        method: "GET",
        url: "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/preview",
        headers: { authorization: "Bearer token-a" },
      });
      expect(response.statusCode).toBe(422);
    }
  });
  it("live/ready 返回服务端 requestId，依赖失败不泄漏原始错误", async () => {
    const { app, dependencies } = fixture();
    openApps.push(app);
    const live = await app.inject({ method: "GET", url: "/live" });
    expect(live.statusCode).toBe(200);
    expect(live.headers["x-request-id"]).toBe(live.json().requestId);
    expect((app.initialConfig as { readonly requestTimeout?: number }).requestTimeout).toBe(15_000);
    dependencies.readiness.probe = async () => {
      throw new Error("postgres://credential-canary@internal");
    };
    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.body).not.toContain("credential-canary");
    expect(ready.json().error).toEqual({
      code: "DEPENDENCY_UNAVAILABLE",
      message: "依赖服务暂时不可用",
      retryable: true,
    });

    const timeoutApp = createApiApp(
      {
        ...dependencies,
        readiness: { probe: () => new Promise(() => undefined) },
      },
      { logger: false, requestTimeoutMs: 20 },
    );
    openApps.push(timeoutApp);
    const timedOut = await timeoutApp.inject({ method: "GET", url: "/ready" });
    expect(timedOut.statusCode).toBe(503);
    expect(timedOut.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");
  });

  it("Thread create/get/list/archive 使用严格 JSON、幂等和游标分页", async () => {
    const { app } = fixture();
    openApps.push(app);
    const headers = { authorization: "Bearer token-a", "idempotency-key": "thread-key-0001" };
    const created = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers,
      payload: { title: "  第一个任务  " },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data).toMatchObject({ id: "thread_1", title: "第一个任务" });
    const replayed = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers,
      payload: { title: "第一个任务" },
    });
    expect(replayed.json().data.id).toBe("thread_1");
    const conflict = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers,
      payload: { title: "其他任务" },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toMatchObject({ code: "CONFLICT", retryable: false });
    const extra = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { ...headers, "idempotency-key": "thread-key-0002" },
      payload: { title: "拒绝", tenantId: "tenant_owner_b" },
    });
    expect(extra.statusCode).toBe(400);

    for (const [idempotency, title] of [
      ["thread-key-0003", "第二个任务"],
      ["thread-key-0004", "第三个任务"],
    ] as const) {
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a", "idempotency-key": idempotency },
        payload: { title },
      });
    }
    const firstPage = await app.inject({
      method: "GET",
      url: "/v1/threads?limit=2",
      headers: { authorization: "Bearer token-a" },
    });
    expect(firstPage.json().data.items).toHaveLength(2);
    const secondPage = await app.inject({
      method: "GET",
      url: `/v1/threads?limit=2&cursor=${encodeURIComponent(firstPage.json().data.nextCursor)}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(secondPage.json().data.items).toHaveLength(1);

    const archived = await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(archived.json().data.status).toBe("archived");
    const repeatedArchive = await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(repeatedArchive.statusCode).toBe(200);
  });

  it("个人任务可以改名，空标题、团队任务和已归档任务统一失败关闭", async () => {
    const { app, ownerA, state } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "rename-personal-thread" },
      payload: { title: "原任务名" },
    });

    const renamed = await app.inject({
      method: "PATCH",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a", "content-type": "application/json" },
      payload: { title: "  新任务名  " },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().data.title).toBe("新任务名");
    expect(state.threads.get(`${ownerA.tenant.id}:thread_1`)?.entity.title).toBe("新任务名");

    const blank = await app.inject({
      method: "PATCH",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a", "content-type": "application/json" },
      payload: { title: "   " },
    });
    expect(blank.statusCode).toBe(400);

    const team = rehydrateTenant(
      {
        id: "tenant_rename_team",
        kind: "team",
        displayName: "改名测试团队",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    const teamOwner = teamBundle({
      suffix: "rename_team_owner",
      tenant: team,
      user: ownerA.user,
      role: "owner",
    });
    state.register("Bearer rename-team-owner", teamOwner);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        authorization: "Bearer rename-team-owner",
        "idempotency-key": "rename-team-thread",
      },
      payload: { title: "团队任务" },
    });
    const teamRename = await app.inject({
      method: "PATCH",
      url: "/v1/threads/thread_2",
      headers: { authorization: "Bearer rename-team-owner", "content-type": "application/json" },
      payload: { title: "不允许改名" },
    });
    expect(teamRename.statusCode).toBe(404);

    await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a" },
    });
    const archivedRename = await app.inject({
      method: "PATCH",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a", "content-type": "application/json" },
      payload: { title: "归档后改名" },
    });
    expect(archivedRename.statusCode).toBe(404);
  });

  it("principal 与 Membership 决定 TenantScope，裸 tenant Header 不能越权", async () => {
    const { app } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-key-tenant" },
      payload: { title: "A 租户任务" },
    });
    const crossTenant = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-b", "x-tenant-id": "tenant_owner_a" },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.json().error.code).toBe("NOT_FOUND");
    const unauthenticated = await app.inject({ method: "GET", url: "/v1/threads/thread_1" });
    expect(unauthenticated.statusCode).toBe(401);
  });

  it("开发 principal 的默认个人 Tenant 可被已授权团队选择器覆盖", async () => {
    const { app, ownerA, state } = fixture();
    openApps.push(app);
    const team = rehydrateTenant(
      {
        id: "tenant_switchable_team",
        kind: "team",
        displayName: "可切换团队",
        createdByUserId: ownerA.user.id,
        createdAt: baseTime,
      },
      ownerA.user,
    );
    const teamOwner = teamBundle({
      suffix: "switchable_team_owner",
      tenant: team,
      user: ownerA.user,
      role: "owner",
    });
    const teamScope = { tenantId: team.id, userId: ownerA.user.id };
    state.tenants.set(key(teamScope, ownerA.user.id), teamOwner);

    const response = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "x-tenant-id": team.id },
    });
    expect(response.statusCode).toBe(200);
  });

  it("生产 JWT user principal 只能把 X-Tenant-Id 当作经 Membership/RLS 二次验证的选择器", async () => {
    const { app, ownerA, ownerB, state } = fixture({ productionPrincipalOnly: true });
    openApps.push(app);
    const missingSelector = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a" },
    });
    expect(missingSelector.statusCode).toBe(400);
    const malformedSelector = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "x-tenant-id": "tenant with spaces" },
    });
    expect(malformedSelector.statusCode).toBe(400);
    const duplicateSelector = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: {
        authorization: "Bearer token-a",
        "x-tenant-id": [ownerA.tenant.id, ownerA.tenant.id],
      },
    });
    expect(duplicateSelector.statusCode).toBe(400);
    const forgedTenant = await app.inject({
      method: "GET",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "x-tenant-id": ownerB.tenant.id },
    });
    expect(forgedTenant.statusCode).toBe(404);

    const created = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        authorization: "Bearer token-a",
        "x-tenant-id": ownerA.tenant.id,
        "idempotency-key": "production-selector-thread-key",
      },
      payload: { title: "生产租户选择器" },
    });
    expect(created.statusCode).toBe(200);
    state.revokeMembership({ tenantId: ownerA.tenant.id, userId: ownerA.user.id });
    const inactiveMembership = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a", "x-tenant-id": ownerA.tenant.id },
    });
    // 有效 JWT 也不能绕过当前 Membership/RLS；外部保持 not_found，不能枚举租户成员关系。
    expect(inactiveMembership.statusCode).toBe(404);
  });

  it("member 可读取但不可归档，权限失败不泄漏 Thread 存在性", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    const creator = createUser(userId("user_team_creator"), baseTime);
    const tenant = rehydrateTenant(
      {
        id: "tenant_team",
        kind: "team",
        displayName: "测试团队",
        createdByUserId: creator.id,
        createdAt: baseTime,
      },
      creator,
    );
    const owner = teamBundle({ suffix: "team_owner", tenant, user: creator, role: "owner" });
    const memberUser = createUser(userId("user_team_member"), baseTime);
    const member = teamBundle({ suffix: "team_member", tenant, user: memberUser, role: "member" });
    state.register("Bearer team-owner", owner);
    state.register("Bearer team-member", member);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer team-owner", "idempotency-key": "team-thread-key" },
      payload: { title: "团队任务" },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/threads/thread_1",
          headers: { authorization: "Bearer team-member" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/v1/threads/thread_1",
          headers: { authorization: "Bearer team-member" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("统一输入返回 durable receipt、稳定重放，并保留显式 follow-up Run", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "input-thread-key" },
      payload: { title: "输入路由" },
    });
    const headers = {
      authorization: "Bearer token-a",
      "idempotency-key": "input-steer-key",
    };
    const first = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers,
      payload: { input: "不要改后端", mode: "auto", expectedRunId: "run_1" },
    });
    const replay = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers,
      payload: { input: "不要改后端", mode: "auto", expectedRunId: "run_1" },
    });
    expect(first.statusCode).toBe(200);
    expect(replay.json().data).toEqual(first.json().data);
    expect(first.json().data).toMatchObject({
      requestedMode: "auto",
      disposition: "pending_steer",
      targetRunId: "run_1",
    });
    const receipt = await app.inject({
      method: "GET",
      url: `/v1/threads/thread_1/inputs/${first.json().data.receiptId}`,
      headers: { authorization: "Bearer token-a" },
    });
    expect(receipt.statusCode).toBe(200);
    const queued = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "input-queue-key" },
      payload: { input: "下一项任务", mode: "follow_up" },
    });
    expect(queued.json().data).toMatchObject({
      requestedMode: "follow_up",
      disposition: "queued",
      queuedRun: { status: "queued" },
    });
    expect(state.inputReceipts).toHaveLength(2);
  });

  it("把已授权附件的文件名与稳定路径只注入本轮 user 输入", async () => {
    const resourceAttachments = {
      resolve: async () => [
        {
          resourceId: resourceId("resource_attachment_1"),
          versionId: resourceVersionId("resource_version_attachment_1"),
          name: "需求说明.md",
          path: "/resources/resource_attachment_1/resource_version_attachment_1/需求说明.md",
          mediaType: "text/markdown",
          sizeBytes: 128,
        },
      ],
    } satisfies NonNullable<ApiDependencies["resourceAttachments"]>;
    const { app, state } = fixture({ resourceAttachments });
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "attachment-thread-key" },
      payload: { title: "附件输入" },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/inputs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "attachment-input-key" },
      payload: {
        input: "请按说明实现",
        mode: "follow_up",
        attachments: [
          {
            resourceId: "resource_attachment_1",
            versionId: "resource_version_attachment_1",
          },
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(state.submittedInputTexts).toEqual([
      `请按说明实现\n\n# 用户在本轮提供的文件\n- ${JSON.stringify({
        文件名: "需求说明.md",
        文件地址: "/resources/resource_attachment_1/resource_version_attachment_1/需求说明.md",
      })}`,
    ]);
  });

  it("以原始字节上传文件，并返回与 Sandbox 一致的稳定路径", async () => {
    const upload = vi.fn(async () => ({
      resourceId: "resource_upload_1" as never,
      versionId: "resource_version_upload_1" as never,
      name: "数据.csv",
      path: "/resources/resource_upload_1/resource_version_upload_1/数据.csv",
      mediaType: "text/csv",
      sizeBytes: 3,
    }));
    const { app } = fixture({ resourceUploads: { upload } });
    openApps.push(app);
    const response = await app.inject({
      method: "POST",
      url: "/v1/resources/uploads",
      headers: {
        authorization: "Bearer token-a",
        "content-type": "application/octet-stream",
        "idempotency-key": "resource-upload-key-0001",
        "x-file-name": encodeURIComponent("数据.csv"),
        "x-file-media-type": "text/csv",
      },
      payload: Buffer.from([1, 2, 3]),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.path).toBe(
      "/resources/resource_upload_1/resource_version_upload_1/数据.csv",
    );
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "resource-upload-key-0001",
        name: "数据.csv",
        mediaType: "text/csv",
        body: new Uint8Array([1, 2, 3]),
      }),
    );
  });

  it("上传请求错误指出头名和正确的 Content-Type，不回显传入值", async () => {
    const upload = vi.fn();
    const { app } = fixture({ resourceUploads: { upload } });
    openApps.push(app);
    const headers = {
      authorization: "Bearer token-a",
      "content-type": "application/octet-stream",
      "idempotency-key": "resource-upload-key-0001",
    };
    const cases: [Record<string, string>, number, string, string][] = [
      [{}, 400, "INVALID_REQUEST", "X-File-Name"],
      [{ "x-file-name": "%canary" }, 400, "INVALID_REQUEST", "X-File-Name"],
      [{ "x-file-name": "%00canary" }, 400, "INVALID_REQUEST", "X-File-Name"],
      [
        { "x-file-name": "a.csv", "x-file-media-type": "canary" },
        400,
        "INVALID_REQUEST",
        "X-File-Media-Type",
      ],
      [
        { "x-file-name": "a.csv", "content-type": "text/csv" },
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type: application/octet-stream",
      ],
    ];
    for (const [extra, status, code, hint] of cases) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/resources/uploads",
        headers: { ...headers, ...extra },
        payload: Buffer.from("file"),
      });
      expect(response.statusCode).toBe(status);
      expect(response.json().error).toEqual({
        code,
        message: expect.stringContaining(hint),
        retryable: false,
      });
      expect(response.body).not.toMatch(/token-a|canary/u);
    }
    expect(upload).not.toHaveBeenCalled();
  });

  it("不等待 Content-Length 已超限的上传正文，并限制未知长度的流", async () => {
    const upload = vi.fn();
    const { app } = fixture({ isolated: true, resourceUploads: { upload } });
    openApps.push(app);
    const { port } = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
    const response = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(Number(port), "127.0.0.1");
      let result = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        socket.write(
          "POST /v1/resources/uploads HTTP/1.1\r\nHost: 127.0.0.1\r\n" +
            "Content-Type: application/octet-stream\r\n" +
            `Content-Length: ${MAX_RESOURCE_UPLOAD_BYTES + 1}\r\n\r\n`,
        );
      });
      socket.on("data", (chunk: string) => (result += chunk));
      socket.on("end", () => resolve(result));
      socket.on("error", reject);
      socket.setTimeout(2_000, () => socket.destroy(new Error("未在正文发送前返回 HTTP 响应")));
    });
    expect(response).toMatch(/^HTTP\/1\.1 413 /u);
    expect(response).toMatch(/connection: close/iu);
    expect(response).toContain('"code":"PAYLOAD_TOO_LARGE"');
    expect(response).toContain("16 MiB");

    const oversized = await app.inject({
      method: "POST",
      url: "/v1/resources/uploads",
      headers: { "content-type": "application/octet-stream", "transfer-encoding": "chunked" },
      payload: Readable.from([Buffer.alloc(MAX_RESOURCE_UPLOAD_BYTES), Buffer.from([1])]),
    });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json().error).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      message: "请求正文不能超过 16 MiB",
      retryable: false,
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("Run 只以 queued 原子入队，幂等重放不产生第二个 Run", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-for-run" },
      payload: { title: "Run 任务" },
    });
    const request = {
      method: "POST" as const,
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-key-0001" },
      payload: { input: "请生成执行结果" },
    };
    state.idempotencyFirstObservations.length = 0;
    state.idempotencyOutcomes.length = 0;
    state.idempotencyBarrier = new AsyncBarrier(2);
    const [first, second] = await Promise.all([app.inject(request), app.inject(request)]);
    expect(first.json().data).toMatchObject({ id: "run_1", status: "queued" });
    expect(second.json().data.id).toBe("run_1");
    expect(state.runs).toHaveLength(1);
    expect(state.idempotencyFirstObservations).toEqual([false, false]);
    expect([...state.idempotencyOutcomes].sort()).toEqual(["created", "replayed"]);

    const conflict = await app.inject({
      ...request,
      payload: { input: "相同幂等键但不同输入" },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toMatchObject({ code: "CONFLICT", retryable: false });

    const loaded = await app.inject({
      method: "GET",
      url: "/v1/threads/thread_1/runs/run_1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(loaded.statusCode).toBe(200);
    expect(loaded.json().data.status).toBe("queued");

    const cancelled = await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1/runs/run_1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(cancelled.json().data.status).toBe("cancelled");
    const repeated = await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1/runs/run_1",
      headers: { authorization: "Bearer token-a" },
    });
    expect(repeated.statusCode).toBe(200);
  });

  it("Slash 与结构化 Skill 调用都固定传给 Run 创建端口，并拒绝双重指定", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-skill-run" },
      payload: { title: "Skill Run" },
    });

    const slash = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-skill-slash" },
      payload: { input: "/review 检查当前修改" },
    });
    expect(slash.statusCode).toBe(200);
    expect(state.submittedRunSkillInvocations.at(-1)).toEqual({
      invocationName: "review",
      args: "检查当前修改",
    });

    const structured = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-skill-structured" },
      payload: {
        input: "检查另一个修改",
        skillInvocation: { skill: "review", args: "只检查安全问题" },
      },
    });
    expect(structured.statusCode).toBe(200);
    expect(state.submittedRunSkillInvocations.at(-1)).toEqual({
      invocationName: "review",
      args: "只检查安全问题",
    });

    const ambiguous = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-skill-ambiguous" },
      payload: {
        input: "/review 检查修改",
        skillInvocation: { skill: "review" },
      },
    });
    expect(ambiguous.statusCode).toBe(400);
  });

  it("Thread 归档竞态由 EnqueueOutboxPort 在事务内重验", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-race-key" },
      payload: { title: "竞态任务" },
    });
    state.enqueueParentInactive = true;
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-race-key" },
      payload: { input: "归档竞态输入" },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("INVALID_STATE");
    expect(state.runs).toHaveLength(0);
  });

  it("Thread 归档后同键同载荷先重放原 Run，不同载荷固定冲突", async () => {
    const { app } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-replay-archived" },
      payload: { title: "归档后回放" },
    });
    const request = {
      method: "POST" as const,
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-replay-archived" },
      payload: { input: "同键原始输入" },
    };
    const first = await app.inject(request);
    expect(first.statusCode).toBe(200);
    await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer token-a" },
    });
    const replay = await app.inject(request);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data).toEqual(first.json().data);
    const conflict = await app.inject({ ...request, payload: { input: "归档后的不同输入" } });
    expect(conflict.statusCode).toBe(409);
  });

  it("Run 输入按 UTF-8 字节而非 UTF-16 字符数限制", async () => {
    const { app } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-input-limit" },
      payload: { title: "输入边界任务" },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-input-limit-key" },
      // 单个 emoji 为 4 字节；字符数远小于 1 MiB，字节数却超过边界。
      payload: { input: "😀".repeat(262_145) },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("INVALID_REQUEST");
  });

  it("拒绝 trim 后为空的 Run 输入", async () => {
    const { app } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-blank-input" },
      payload: { title: "空白输入任务" },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-blank-input-key" },
      payload: { input: " \n\t " },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("INVALID_REQUEST");
  });

  it("HTTP body 上限覆盖 1 MiB 解码输入的 JSON 转义，不以 wire 字节误拒绝", async () => {
    const { app } = fixture();
    openApps.push(app);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "thread-escaped-input" },
      payload: { title: "转义输入任务" },
    });
    // 每个 \u0001 在网络上占六字节，解析后仅占一个 UTF-8 字节。
    const escaped = "\\u0001".repeat(1_048_576);
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: {
        authorization: "Bearer token-a",
        "idempotency-key": "run-escaped-input-key",
        "content-type": "application/json",
      },
      payload: `{"input":"${escaped}"}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.status).toBe("queued");
  });

  it("超限请求体和无效游标只返回固定 ErrorEnvelope", async () => {
    const { dependencies } = fixture();
    const app = createApiApp(dependencies, { logger: false, bodyLimitBytes: 128 });
    openApps.push(app);
    const oversized = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "oversize-key" },
      payload: { title: "x".repeat(500) },
    });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json().error).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      message: "请求正文不能超过 128 字节",
      retryable: false,
    });
    expect(Object.keys(oversized.json())).toEqual(["version", "requestId", "error"]);
    const missingIdempotency = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a" },
      payload: { title: "缺少幂等键" },
    });
    expect(missingIdempotency.statusCode).toBe(400);
    expect(missingIdempotency.json().error).toMatchObject({
      code: "INVALID_REQUEST",
      message: expect.stringContaining("Idempotency-Key"),
    });
    const sharedHeaderCases = [
      { authorization: "Bearer token-a", "idempotency-key": "bad" },
      {
        authorization: "Bearer token-a",
        "idempotency-key": ["thread-create-key-0001", "thread-create-key-0002"],
      },
      {
        authorization: "Bearer token-a, Bearer token-a",
        "idempotency-key": "thread-create-key-0001",
      },
    ];
    for (const [index, headers] of sharedHeaderCases.entries()) {
      const rejected = await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers,
        payload: { title: "header contract" },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error).toMatchObject({
        code: "INVALID_REQUEST",
        message: expect.stringContaining(index < 2 ? "Idempotency-Key" : "Authorization"),
      });
    }
    const cursor = await app.inject({
      method: "GET",
      url: "/v1/threads?cursor=not-a-cursor",
      headers: { authorization: "Bearer token-a" },
    });
    expect(cursor.statusCode).toBe(400);
    expect(cursor.json().error).toEqual({
      code: "INVALID_REQUEST",
      message: "cursor 查询参数无效",
      retryable: false,
    });
  });

  it("Thread 与 Run 创建遇到不可用 Agent Revision 时返回专用 409 错误信封", async () => {
    const unavailable = () =>
      new PersistenceError("AGENT_REVISION_UNAVAILABLE", "内部 Revision 诊断不得泄漏");
    const expectedError = {
      code: "AGENT_REVISION_UNAVAILABLE",
      message: "所选 Agent 当前不可用，请联系管理员或选择其他 Agent",
      retryable: false,
    };

    const threadFixture = fixture();
    const threadApp = createApiApp(
      {
        ...threadFixture.dependencies,
        createCapability: createApiCreateCapability({
          threadCreation: {
            createThread: async () => {
              throw unavailable();
            },
          },
          enqueueOutbox: threadFixture.state,
          threadInputs: threadFixture.state,
        }),
      },
      { logger: false },
    );
    openApps.push(threadApp);
    const threadResponse = await threadApp.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "agent-unavailable-thread" },
      payload: { title: "不可用 Agent" },
    });
    expect(threadResponse.statusCode).toBe(409);
    expect(threadResponse.json().error).toEqual(expectedError);

    const runFixture = fixture();
    const runApp = createApiApp(
      {
        ...runFixture.dependencies,
        createCapability: createApiCreateCapability({
          threadCreation: runFixture.state,
          threadInputs: runFixture.state,
          enqueueOutbox: {
            replayQueuedRun: runFixture.state.replayQueuedRun.bind(runFixture.state),
            createQueuedRun: async () => {
              throw unavailable();
            },
          },
        }),
      },
      { logger: false },
    );
    openApps.push(runApp);
    const createdThread = await runApp.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "agent-available-thread" },
      payload: { title: "Run 不可用 Agent" },
    });
    expect(createdThread.statusCode).toBe(200);
    const runResponse = await runApp.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "agent-unavailable-run" },
      payload: { input: "启动 Run" },
    });
    expect(runResponse.statusCode).toBe(409);
    expect(runResponse.json().error).toEqual(expectedError);
  });

  it("创建能力必须显式签发，缺失时服务仍就绪且创建路由不存在", async () => {
    const { app, dependencies } = fixture({ enableCreate: false });
    openApps.push(app);
    expect((await app.inject({ method: "GET", url: "/ready" })).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/threads",
          headers: { authorization: "Bearer token-a", "idempotency-key": "disabled-key" },
          payload: { title: "不会创建" },
        })
      ).statusCode,
    ).toBe(404);
    expect(() =>
      createApiApp(
        {
          ...dependencies,
          createCapability: {
            threadCreation: {} as ThreadCreationPort,
            enqueueOutbox: {} as EnqueueOutboxPort,
          } as unknown as NonNullable<ApiDependencies["createCapability"]>,
        },
        { logger: false },
      ),
    ).toThrow("必须由 createApiCreateCapability 签发");
  });

  it("App 创建后替换依赖或能力端口，不会改变已注册路由使用的能力快照", async () => {
    const { dependencies, state } = fixture();
    const replacement = new FakeApiState();
    const mutableDependencies = { ...dependencies };
    let capabilityReads = 0;
    let issued = mutableDependencies.createCapability;
    Object.defineProperty(mutableDependencies, "createCapability", {
      configurable: true,
      enumerable: true,
      get: () => {
        capabilityReads += 1;
        return issued;
      },
      set: (value) => {
        issued = value;
      },
    });
    const app = createApiApp(mutableDependencies, { logger: false });
    openApps.push(app);
    mutableDependencies.createCapability = createApiCreateCapability({
      threadCreation: replacement,
      enqueueOutbox: replacement,
      threadInputs: replacement,
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "snapshot-key" },
      payload: { title: "能力快照" },
    });
    expect(response.statusCode).toBe(200);
    expect(capabilityReads).toBe(1);
    expect(state.threads.size).toBe(1);
    expect(replacement.threads.size).toBe(0);
  });

  it("命令端在事务边界重验成员资格，认证后的撤权不能产生 Thread 或 Run", async () => {
    const threadFixture = fixture();
    openApps.push(threadFixture.app);
    const scope = {
      tenantId: threadFixture.ownerA.tenant.id,
      userId: threadFixture.ownerA.user.id,
    };
    threadFixture.state.beforeThreadCreate = () => threadFixture.state.revokeCommands(scope);
    const deniedThread = await threadFixture.app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "revoke-thread-key" },
      payload: { title: "撤权竞态" },
    });
    expect(deniedThread.statusCode).toBe(404);
    expect(threadFixture.state.threads.size).toBe(0);

    const runFixture = fixture();
    openApps.push(runFixture.app);
    await runFixture.app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer token-a", "idempotency-key": "run-parent-key" },
      payload: { title: "Run 父任务" },
    });
    const runScope = { tenantId: runFixture.ownerA.tenant.id, userId: runFixture.ownerA.user.id };
    runFixture.state.beforeRunCreate = () => runFixture.state.revokeCommands(runScope);
    const deniedRun = await runFixture.app.inject({
      method: "POST",
      url: "/v1/threads/thread_1/runs",
      headers: { authorization: "Bearer token-a", "idempotency-key": "revoke-run-key" },
      payload: { input: "撤权竞态输入" },
    });
    expect(deniedRun.statusCode).toBe(404);
    expect(runFixture.state.runs.size).toBe(0);
  });

  it("归档命令在锁内重验角色，认证后的降权不能归档", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    const ownerUser = createUser(userId("user_race_owner"), baseTime);
    const raceTenant = rehydrateTenant(
      {
        id: "tenant_race",
        kind: "team",
        displayName: "竞态测试团队",
        createdByUserId: ownerUser.id,
        createdAt: baseTime,
      },
      ownerUser,
    );
    const owner = teamBundle({
      suffix: "race_owner",
      tenant: raceTenant,
      user: ownerUser,
      role: "owner",
    });
    const adminUser = createUser(userId("user_race_admin"), baseTime);
    const admin = teamBundle({
      suffix: "race_admin",
      tenant: owner.tenant,
      user: adminUser,
      role: "admin",
    });
    state.register("Bearer race-owner", owner);
    state.register("Bearer race-admin", admin);
    await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: { authorization: "Bearer race-owner", "idempotency-key": "archive-race-parent" },
      payload: { title: "归档竞态" },
    });
    const adminScope = { tenantId: admin.tenant.id, userId: admin.user.id };
    state.beforeArchive = () => state.overrideRole(adminScope, "member");
    const response = await app.inject({
      method: "DELETE",
      url: "/v1/threads/thread_1",
      headers: { authorization: "Bearer race-admin" },
    });
    expect(response.statusCode).toBe(404);
    expect(state.threads.get(`${owner.tenant.id}:thread_1`)?.entity.status).toBe("active");
  });

  it("公开 API 指出无效或缺失的字段，不回显客户端传入的数据", async () => {
    const { app } = fixture();
    openApps.push(app);
    const headers = { authorization: "Bearer token-a", "idempotency-key": "field-error-key" };
    for (const [url, payload, hint] of [
      ["/v1/threads/thread_1/runs", {}, "input"],
      [
        "/v1/threads/thread_1/runs",
        { input: "hello", attachments: [{}] },
        "attachments.resourceId",
      ],
      ["/v1/threads", { title: { secret: "value-canary" } }, "title"],
      ["/v1/threads", { title: "hello", "secret-key-canary": "value-canary" }, "不支持的字段"],
    ] as const) {
      const result = await app.inject({ method: "POST", url, headers, payload });
      expect(result.statusCode).toBe(400);
      expect(result.json().error).toMatchObject({
        code: "INVALID_REQUEST",
        retryable: false,
        message: expect.stringContaining(hint),
      });
      expect(result.body).not.toMatch(/token-a|secret-key-canary|value-canary/u);
    }
  });

  it("畸形 JSON、错误媒体类型和原型污染键均返回固定错误信封", async () => {
    const { app } = fixture();
    openApps.push(app);
    const headers = {
      authorization: "Bearer token-a",
      "idempotency-key": "raw-payload-key",
      "content-type": "application/json",
    };
    for (const payload of [
      '{"title":',
      '{"title":"原型键","__proto__":{"polluted":true}}',
      '{"title":"构造器键","constructor":{"prototype":{"polluted":true}}}',
    ]) {
      const response = await app.inject({ method: "POST", url: "/v1/threads", headers, payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("INVALID_REQUEST");
      expect(Object.keys(response.json())).toEqual(["version", "requestId", "error"]);
    }
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();

    const media = await app.inject({
      method: "POST",
      url: "/v1/threads",
      headers: {
        authorization: "Bearer token-a",
        "idempotency-key": "media-type-key",
        "content-type": "text/plain",
      },
      payload: "plain text",
    });
    expect(media.statusCode).toBe(415);
    expect(media.json().error).toEqual({
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "请使用 Content-Type: application/json",
      retryable: false,
    });
  });

  it("签名游标拒绝篡改、跨租户和同租户跨用户重放", async () => {
    const { app, state } = fixture();
    openApps.push(app);
    for (const [keyValue, title] of [
      ["cursor-bind-key-1", "第一页"],
      ["cursor-bind-key-2", "第二页"],
    ]) {
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a", "idempotency-key": keyValue },
        payload: { title },
      });
    }
    const page = await app.inject({
      method: "GET",
      url: "/v1/threads?limit=1",
      headers: { authorization: "Bearer token-a" },
    });
    const cursorValue = page.json().data.nextCursor as string;
    const tampered = `${cursorValue.slice(0, -1)}${cursorValue.endsWith("A") ? "B" : "A"}`;
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/v1/threads?cursor=${encodeURIComponent(tampered)}`,
          headers: { authorization: "Bearer token-a" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/v1/threads?cursor=${encodeURIComponent(cursorValue)}`,
          headers: { authorization: "Bearer token-b" },
        })
      ).statusCode,
    ).toBe(400);

    const teamCreator = createUser(userId("user_cursor_team_owner"), baseTime);
    const teamTenant = rehydrateTenant(
      {
        id: "tenant_cursor_team",
        kind: "team",
        displayName: "游标绑定团队",
        createdByUserId: teamCreator.id,
        createdAt: baseTime,
      },
      teamCreator,
    );
    const teamOwner = teamBundle({
      suffix: "cursor_team_owner",
      tenant: teamTenant,
      user: teamCreator,
      role: "owner",
    });
    state.register("Bearer cursor-team-owner", teamOwner);
    for (const [keyValue, title] of [
      ["cursor-team-key-1", "团队第一页"],
      ["cursor-team-key-2", "团队第二页"],
    ]) {
      await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: { authorization: "Bearer cursor-team-owner", "idempotency-key": keyValue },
        payload: { title },
      });
    }
    const teamPage = await app.inject({
      method: "GET",
      url: "/v1/threads?limit=1",
      headers: { authorization: "Bearer cursor-team-owner" },
    });
    const teamCursor = teamPage.json().data.nextCursor as string;
    const secondUser = createUser(userId("user_same_tenant"), baseTime);
    const member = teamBundle({
      suffix: "same_tenant",
      tenant: teamTenant,
      user: secondUser,
      role: "member",
    });
    state.register("Bearer same-tenant", member);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/v1/threads?cursor=${encodeURIComponent(teamCursor)}`,
          headers: { authorization: "Bearer same-tenant" },
        })
      ).statusCode,
    ).toBe(400);
  });
});

describe("Thread 游标签名密钥轮换", () => {
  const oldSecret = Buffer.alloc(32, 1).toString("base64url");
  const newSecret = Buffer.alloc(32, 2).toString("base64url");
  const scope = { tenantId: tenantId("tenant_cursor"), userId: userId("user_cursor") };
  const cursor = { updatedAt: baseTime, id: threadId("thread_cursor") };
  let now = baseTime;
  const clock = { now: () => now };
  const timing = { clock, ttlMilliseconds: 10_000, maximumTtlMilliseconds: 10_000 };

  it("轮换期读取旧 kid、新写入使用 active kid，移除旧 key 后拒绝旧游标", () => {
    const oldCodec = createThreadCursorCodec({
      activeKid: "key-old",
      keys: [{ kid: "key-old", secret: oldSecret }],
      ...timing,
    });
    const oldToken = oldCodec.encode(scope, cursor);
    const rotated = createThreadCursorCodec({
      activeKid: "key-new",
      keys: [
        { kid: "key-old", secret: oldSecret },
        { kid: "key-new", secret: newSecret },
      ],
      ...timing,
    });
    now = isoTimestamp("2099-07-26T08:00:05.000Z");
    expect(rotated.decode(scope, oldToken)).toEqual(cursor);
    const newToken = rotated.encode(scope, cursor);
    const encodedPayload = newToken.split(".")[0];
    if (encodedPayload === undefined) throw new Error("测试游标缺少载荷");
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    expect(payload).toMatchObject({
      v: 1,
      kid: "key-new",
      ...scope,
      issuedAt: now,
      expiresAt: "2099-07-26T08:00:15.000Z",
      ...cursor,
    });
    now = isoTimestamp("2099-07-26T08:00:10.000Z");
    expect(() => rotated.decode(scope, oldToken)).toThrow("任务分页游标无效");
    const retired = createThreadCursorCodec({
      activeKid: "key-new",
      keys: [{ kid: "key-new", secret: newSecret }],
      ...timing,
    });
    expect(() => retired.decode(scope, oldToken)).toThrow("任务分页游标无效");
  });

  it("拒绝未来签发时间和超过本地最大寿命的有效签名游标", () => {
    now = baseTime;
    const futureClock = { now: () => isoTimestamp("2099-07-26T08:00:01.000Z") };
    const futureSigner = createThreadCursorCodec({
      activeKid: "key-old",
      keys: [{ kid: "key-old", secret: oldSecret }],
      clock: futureClock,
      ttlMilliseconds: 10_000,
      maximumTtlMilliseconds: 20_000,
    });
    const verifier = createThreadCursorCodec({
      activeKid: "key-old",
      keys: [{ kid: "key-old", secret: oldSecret }],
      ...timing,
    });
    expect(() => verifier.decode(scope, futureSigner.encode(scope, cursor))).toThrow(
      "任务分页游标无效",
    );

    const longLivedSigner = createThreadCursorCodec({
      activeKid: "key-old",
      keys: [{ kid: "key-old", secret: oldSecret }],
      clock,
      ttlMilliseconds: 20_000,
      maximumTtlMilliseconds: 20_000,
    });
    expect(() => verifier.decode(scope, longLivedSigner.encode(scope, cursor))).toThrow(
      "任务分页游标无效",
    );
  });

  it("拒绝弱密钥、重复 kid 和不存在的 active kid", () => {
    expect(() =>
      createThreadCursorCodec({
        activeKid: "key-old",
        keys: [{ kid: "key-old", secret: Buffer.alloc(16).toString("base64url") }],
        ...timing,
      }),
    ).toThrow("32 到 64 字节");
    expect(() =>
      createThreadCursorCodec({
        activeKid: "key-old",
        keys: [
          { kid: "key-old", secret: oldSecret },
          { kid: "key-old", secret: newSecret },
        ],
        ...timing,
      }),
    ).toThrow("无效或重复");
    expect(() =>
      createThreadCursorCodec({
        activeKid: "key-new",
        keys: [{ kid: "key-old", secret: oldSecret }],
        ...timing,
      }),
    ).toThrow("当前签名密钥不存在");
  });

  it("协议允许的最大 ID 可往返，超过推导载荷上限的输入被拒绝", () => {
    now = baseTime;
    const maximumScope = {
      tenantId: tenantId(`t${"a".repeat(127)}`),
      userId: userId(`u${"b".repeat(127)}`),
    };
    const maximumCursor = {
      updatedAt: baseTime,
      id: threadId(`i${"c".repeat(127)}`),
    };
    const codec = createThreadCursorCodec({
      activeKid: "k".repeat(32),
      keys: [{ kid: "k".repeat(32), secret: oldSecret }],
      ...timing,
    });
    const token = codec.encode(maximumScope, maximumCursor);
    expect(token.length).toBeGreaterThan(512);
    expect(codec.decode(maximumScope, token)).toEqual(maximumCursor);

    const oversizedScope = {
      ...maximumScope,
      tenantId: `t${"a".repeat(128)}` as typeof maximumScope.tenantId,
    };
    expect(() => codec.encode(oversizedScope, maximumCursor)).toThrow("任务分页游标无效");
    expect(() => codec.decode(maximumScope, "a".repeat(2_000))).toThrow("任务分页游标无效");
  });

  it("定时任务 API 列表与创建共享 Tenant 身份和幂等命令", async () => {
    const task = {
      id: "automation_1",
      tenantId: "tenant_owner_a",
      ownerUserId: "user_owner_a",
      sourceThreadId: "thread_1",
      targetThreadId: "thread_1",
      name: "每日摘要",
      instruction: "生成摘要",
      timezone: "Asia/Shanghai",
      status: "active" as const,
      overlapPolicy: "coalesce" as const,
      nextRunAt: "2099-07-27T01:00:00.000Z",
      currentRevision: 1,
      createdAt: baseTime,
      updatedAt: baseTime,
    };
    const scheduledTasks: NonNullable<ApiDependencies["scheduledTasks"]> = {
      list: vi.fn(async () => [task]),
      mutate: vi.fn(async () => ({ outcome: "applied" as const, task })),
    };
    const { app } = fixture({ scheduledTasks });
    const list = await app.inject({
      method: "GET",
      url: "/v1/automations",
      headers: { authorization: "Bearer token-a" },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items).toHaveLength(1);
    const created = await app.inject({
      method: "POST",
      url: "/v1/automations",
      headers: {
        authorization: "Bearer token-a",
        "content-type": "application/json",
        "idempotency-key": "automation-create-1",
      },
      payload: {
        targetThreadId: "thread_1",
        name: "每日摘要",
        instruction: "生成摘要",
        firstRunAt: "2099-07-27T01:00:00.000Z",
        timezone: "Asia/Shanghai",
      },
    });
    expect(created.statusCode).toBe(200);
    expect(scheduledTasks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: "automation-create-1",
        mutation: expect.objectContaining({ action: "create", targetThreadId: "thread_1" }),
      }),
    );
    await app.close();
  });
});

// 按完整 SSE 事件（以空行结束）读取：网络 chunk 可能在帧中间或多字节字符中间切开，
// 因此先按字节流式解码并累积缓冲，只把完整帧交给断言；每次读取都有截止时间，避免无限挂起。
function createSseFrameReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const append = (chunk: Uint8Array) => {
    pending = `${pending}${decoder.decode(chunk, { stream: true })}`.replace(/\r\n/gu, "\n");
  };
  return {
    async nextFrame(timeoutMs = 3_000): Promise<string> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const boundary = pending.indexOf("\n\n");
        if (boundary >= 0) {
          const frame = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          return frame;
        }
        const chunk = await readWithin(reader, deadline - Date.now());
        if (chunk.done) throw new Error("SSE 流在完整事件到达前结束");
        append(chunk.value);
      }
    },
    // 撤权后的预期结束：只接受干净的 EOF，或连接被服务端断开；其他读取错误直接失败。
    async drainUntilEnd(timeoutMs = 3_000): Promise<string> {
      const deadline = Date.now() + timeoutMs;
      let text = pending;
      for (;;) {
        let chunk: SseChunkResult;
        try {
          chunk = await readWithin(reader, deadline - Date.now());
        } catch (error) {
          if (error instanceof TypeError && /terminated/u.test(error.message)) return text;
          throw error;
        }
        if (chunk.done) return text + decoder.decode();
        text += decoder.decode(chunk.value, { stream: true });
      }
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
}

type SseChunkResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

function readWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  remainingMs: number,
): Promise<SseChunkResult> {
  if (remainingMs <= 0) return Promise.reject(new Error("等待 SSE 数据超时"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("等待 SSE 数据超时")), remainingMs);
  });
  return Promise.race([reader.read(), timeout]).finally(() => clearTimeout(timer));
}

describe("请求头真实路由契约", () => {
  it("真实 HTTP 重复 Authorization 原始头统一返回 400 INVALID_REQUEST", async () => {
    const { app } = fixture({ isolated: true });
    const response = await sendRepeatedAuthorization(app, "/v1/threads");
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code, response.body).toBe("INVALID_REQUEST");
  });

  it("API 真实路由拒绝逗号连接的单个 Authorization 头", async () => {
    const { app } = fixture();
    try {
      for (const authorization of [
        ["Bearer token-a", "Bearer token-a"],
        "Bearer token-a, Bearer token-a",
      ]) {
        const response = await app.inject({
          method: "GET",
          url: "/v1/threads",
          headers: { authorization: authorization as unknown as string },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe("INVALID_REQUEST");
      }
    } finally {
      await app.close();
    }
  });

  it("显式 /browser 或未启用技能被拒绝时返回 422 INVALID_STATE 与清晰中文提示", async () => {
    const { app, state } = fixture({ isolated: true });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/v1/threads",
        headers: {
          authorization: "Bearer token-a",
          "content-type": "application/json",
          "idempotency-key": "skill-unavailable-thread-create",
        },
        payload: { title: "技能不可用测试" },
      });
      expect(created.statusCode).toBe(200);
      const createdThreadId = created.json().data.id as string;

      state.rejectSkillUnavailable = true;

      const browserInput = await app.inject({
        method: "POST",
        url: `/v1/threads/${createdThreadId}/inputs`,
        headers: {
          authorization: "Bearer token-a",
          "content-type": "application/json",
          "idempotency-key": "skill-unavailable-browser-input",
        },
        payload: { input: "/browser 打开 https://example.com", mode: "auto" },
      });
      expect(browserInput.statusCode).toBe(422);
      expect(browserInput.json().error).toEqual({
        code: "INVALID_STATE",
        message:
          "当前 Agent 未启用沙箱浏览器能力，无法使用 /browser；请联系管理员在后台开启后再试。",
        retryable: false,
      });

      const customSkillRun = await app.inject({
        method: "POST",
        url: `/v1/threads/${createdThreadId}/runs`,
        headers: {
          authorization: "Bearer token-a",
          "content-type": "application/json",
          "idempotency-key": "skill-unavailable-custom-run",
        },
        payload: { input: "/custom-skill 生成报告" },
      });
      expect(customSkillRun.statusCode).toBe(422);
      expect(customSkillRun.json().error).toEqual({
        code: "INVALID_STATE",
        message: "当前 Agent 未安装或未启用技能 /custom-skill，请检查技能名称或联系管理员配置。",
        retryable: false,
      });
    } finally {
      await app.close();
    }
  });

  it("GET /v1/threads 为存在 queued 或 running Run 的会话返回 hasActiveRun: true，其余省略", async () => {
    const { app, state } = fixture({ isolated: true });
    try {
      const headers = {
        authorization: "Bearer token-a",
        "content-type": "application/json",
      };
      const create = async (title: string, key: string) => {
        const response = await app.inject({
          method: "POST",
          url: "/v1/threads",
          headers: { ...headers, "idempotency-key": key },
          payload: { title },
        });
        expect(response.statusCode).toBe(200);
        return response.json().data.id as string;
      };
      const runningThreadId = await create("运行中会话", "has-active-run-1");
      const doneThreadId = await create("已完成会话", "has-active-run-2");
      const idleThreadId = await create("空闲会话", "has-active-run-3");

      const started = await app.inject({
        method: "POST",
        url: `/v1/threads/${runningThreadId}/runs`,
        headers: { ...headers, "idempotency-key": "has-active-run-start-1" },
        payload: { input: "开始分析" },
      });
      expect(started.statusCode).toBe(200);
      const startedRunId = started.json().data.id as string;

      const finished = await app.inject({
        method: "POST",
        url: `/v1/threads/${doneThreadId}/runs`,
        headers: { ...headers, "idempotency-key": "has-active-run-start-2" },
        payload: { input: "已完成任务" },
      });
      expect(finished.statusCode).toBe(200);
      const doneRunId = finished.json().data.id as string;
      const findRunEntry = (runId: string) => {
        const entry = [...state.runs.entries()].find(([, stored]) => stored.entity.id === runId);
        if (entry === undefined) throw new Error(`缺少测试 Run: ${runId}`);
        return entry;
      };
      const [doneKey, doneRun] = findRunEntry(doneRunId);
      const runningDone = transitionRun(doneRun.entity, "running", baseTime);
      state.runs.set(doneKey, {
        entity: transitionRun(runningDone, "succeeded", baseTime),
        version: doneRun.version + 2n,
      });

      const listed = await app.inject({
        method: "GET",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a" },
      });
      expect(listed.statusCode).toBe(200);
      const byId = new Map<string, { hasActiveRun?: boolean }>(
        (listed.json().data.items as Array<{ id: string; hasActiveRun?: boolean }>).map((item) => [
          item.id,
          item,
        ]),
      );
      expect(byId.get(runningThreadId)?.hasActiveRun).toBe(true);
      expect(byId.get(doneThreadId)?.hasActiveRun).toBeUndefined();
      expect(byId.get(idleThreadId)?.hasActiveRun).toBeUndefined();

      const [activeKey, activeRun] = findRunEntry(startedRunId);
      const activeRunning = transitionRun(activeRun.entity, "running", baseTime);
      state.runs.set(activeKey, {
        entity: transitionRun(activeRunning, "waiting", baseTime),
        version: activeRun.version + 2n,
      });
      const listedWaiting = await app.inject({
        method: "GET",
        url: "/v1/threads",
        headers: { authorization: "Bearer token-a" },
      });
      const waitingItem = (
        listedWaiting.json().data.items as Array<{ id: string; hasActiveRun?: boolean }>
      ).find((item) => item.id === runningThreadId);
      expect(waitingItem?.hasActiveRun).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
