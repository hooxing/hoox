import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import {
  coercedPgErrorCode,
  mapPersistenceError,
  PersistenceOutcomeUnknownCause,
  PersistenceUnavailableCause,
} from "./errors.js";

export interface PostgresPoolOptions {
  readonly connectionString: string;
  /** production 必须由共享传输契约显式提供，不能让 connection string 降级或覆盖 TLS。 */
  readonly ssl?: Readonly<{ readonly rejectUnauthorized: true }>;
  /** 运行进程只能以此最小权限登录角色连接；禁止依赖可被继承或 SET ROLE 的上游身份。 */
  readonly expectedRuntimeRole?: string;
  readonly applicationName?: string;
  readonly schema?: string;
  readonly maxConnections?: number;
  readonly idleTimeoutMs?: number;
  readonly connectionTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  /** withTransaction / withTenantTransaction 的默认客户端截止时间。 */
  readonly transactionDeadlineMs?: number;
  /**
   * 为带参数的单语句查询自动使用按 SQL 文本哈希命名的预备语句，让每条连接复用执行计划。
   * generic 适用于按稳定键查询且需要跳过首批自定义计划的连接。
   * 只用于直连 PostgreSQL 的进程；事务级连接池（如 PgBouncer transaction 模式）不能开启。
   */
  readonly preparedStatements?: boolean | "generic";
  readonly onBackgroundError?: (error: ReturnType<typeof mapPersistenceError>) => void;
}

const schemaPattern = /^[a-z][a-z0-9_]{0,62}$/;
const transactionDeadlines = new WeakMap<Pool, number>();
const isolationLevels = new Set(["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]);
const poolObservations = channel("hoox.postgres.pool");
const queryObservations = channel("hoox.postgres.query");
const observedClients = new WeakSet<PoolClient>();

function classifyPostgresQuery(sql: string): string {
  const normalized = sql.replace(/^\s+/u, "").slice(0, 512).toLowerCase();
  if (
    normalized.startsWith("begin") ||
    normalized.startsWith("commit") ||
    normalized.startsWith("rollback") ||
    normalized.startsWith("savepoint") ||
    normalized.startsWith("release ") ||
    normalized.startsWith("select set_config(")
  ) {
    return "tx_control";
  }
  if (normalized.includes("run_claims")) {
    if (normalized.includes("expires_at") && normalized.includes("update"))
      return "heartbeat_renew";
    return "run_claim";
  }
  if (normalized.includes("run_dispatch_outbox")) return "dispatch_claim";
  if (normalized.includes("worker_tenant_assignments")) return "tenant_assignment";
  if (normalized.includes("run_events")) {
    return normalized.startsWith("insert") ? "run_events_write" : "run_events_read";
  }
  if (
    normalized.includes("api_keys") ||
    normalized.includes("end_users") ||
    normalized.includes("memberships")
  ) {
    return "auth_lookup";
  }
  if (normalized.includes("thread_sandbox") || normalized.includes("sandbox_")) {
    return "sandbox_state";
  }
  if (
    normalized.includes("thread_context") ||
    normalized.includes("thread_inputs") ||
    normalized.includes("tool_observations")
  ) {
    return "thread_context";
  }
  if (
    normalized.includes("tombstone") ||
    normalized.includes("retention") ||
    normalized.includes("blob_objects")
  ) {
    return "scheduler_cleanup";
  }
  if (
    normalized.startsWith("select") &&
    normalized.includes("from runs") &&
    normalized.includes("status") &&
    !normalized.includes("join")
  ) {
    return "cancel_check";
  }
  if (
    normalized.includes("runs") ||
    normalized.includes("thread_execution_heads") ||
    normalized.includes("thread_follow_up_queue") ||
    normalized.includes("execution_attempts")
  ) {
    return "run_state";
  }
  return "other";
}

function queryTextFromArgs(config: unknown): string | undefined {
  if (typeof config === "string") return config;
  if (typeof config === "object" && config !== null && "text" in config) {
    const text = (config as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return undefined;
}

function installQueryObserver(client: PoolClient, poolName: string): void {
  if (observedClients.has(client)) return;
  observedClients.add(client);
  const original = client.query.bind(client) as (...args: unknown[]) => unknown;
  const wrapped = (config: unknown, values?: unknown, callback?: unknown): unknown => {
    if (!queryObservations.hasSubscribers) return original(config, values, callback);
    const text = queryTextFromArgs(config);
    if (text === undefined) return original(config, values, callback);
    const category = classifyPostgresQuery(text);
    const atMs = Date.now();
    const start = performance.now();
    const publish = (outcome: "ok" | "failed") =>
      queryObservations.publish({
        name: poolName,
        category,
        atMs,
        durationMs: performance.now() - start,
        outcome,
      });
    if (typeof values === "function") {
      const cb = values as (err: unknown, result: unknown) => void;
      return original(config, (err: unknown, result: unknown) => {
        publish(err ? "failed" : "ok");
        cb(err, result);
      });
    }
    if (typeof callback === "function") {
      const cb = callback as (err: unknown, result: unknown) => void;
      return original(config, values, (err: unknown, result: unknown) => {
        publish(err ? "failed" : "ok");
        cb(err, result);
      });
    }
    const result = original(config, values, callback);
    if (
      result !== null &&
      typeof result === "object" &&
      "then" in result &&
      typeof (result as Promise<unknown>).then === "function"
    ) {
      return (result as Promise<unknown>).then(
        (value) => {
          publish("ok");
          return value;
        },
        (error: unknown) => {
          publish("failed");
          throw error;
        },
      );
    }
    return result;
  };
  (client as unknown as { query: typeof wrapped }).query = wrapped;
}

type PoolConnectCallback = Parameters<Pool["connect"]>[0];

class ObservedPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: PoolConnectCallback): void;
  override connect(callback?: PoolConnectCallback): Promise<PoolClient> | undefined {
    const atMs = Date.now();
    const start = performance.now();
    const queued = this.idleCount === 0 && this.totalCount >= (this.options.max ?? 10);
    const report = (err: Error | undefined) =>
      poolObservations.publish({
        name: this.options.application_name,
        atMs,
        durationMs: performance.now() - start,
        queued,
        outcome: err ? "failed" : "acquired",
      });
    if (callback !== undefined) {
      super.connect((err, client, done) => {
        report(err);
        callback(err, client, done);
      });
      this.observeWaiters();
      return;
    }
    const connection = super.connect();
    this.observeWaiters();
    return connection.then(
      (client) => {
        report(undefined);
        return client;
      },
      (error: Error) => {
        report(error);
        throw error;
      },
    );
  }

  private observeWaiters(): void {
    if (this.waitingCount > 0)
      poolObservations.publish({
        name: this.options.application_name,
        atMs: Date.now(),
        waiters: this.waitingCount,
      });
  }
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < minimum || resolved > maximum) {
    throw new TypeError(`${name} 必须是 ${minimum} 到 ${maximum} 之间的整数`);
  }
  return resolved;
}

export function assertSafeSchemaName(schema: string): void {
  if (!schemaPattern.test(schema)) {
    throw new TypeError("PostgreSQL schema 名称只能包含小写字母、数字和下划线");
  }
}

export function createPostgresPool(options: PostgresPoolOptions): Pool {
  if (options.connectionString.trim().length === 0) {
    throw new TypeError("DATABASE_URL 不能为空");
  }
  if (options.schema !== undefined) assertSafeSchemaName(options.schema);
  const config: PoolConfig = {
    connectionString: options.connectionString,
    ...(options.ssl === undefined ? {} : { ssl: options.ssl }),
    application_name: options.applicationName ?? "hoox",
    max: boundedInteger(options.maxConnections, 10, 1, 100, "maxConnections"),
    idleTimeoutMillis: boundedInteger(
      options.idleTimeoutMs,
      30_000,
      1_000,
      600_000,
      "idleTimeoutMs",
    ),
    connectionTimeoutMillis: boundedInteger(
      options.connectionTimeoutMs,
      5_000,
      100,
      60_000,
      "connectionTimeoutMs",
    ),
    statement_timeout: boundedInteger(
      options.statementTimeoutMs,
      30_000,
      100,
      600_000,
      "statementTimeoutMs",
    ),
    // 不把 public 放入业务连接的解析路径，避免同名对象劫持；pg_catalog 仍由 PostgreSQL 隐式提供。
    // RLS 视图展开后的估算成本会触发昂贵的 JIT 编译，短事务应直接执行。
    options: [
      ...(options.schema === undefined ? [] : [`-c search_path=${options.schema}`]),
      "-c jit=off",
      ...(options.preparedStatements === "generic"
        ? ["-c plan_cache_mode=force_generic_plan"]
        : []),
    ].join(" "),
  };
  const pool =
    poolObservations.hasSubscribers || queryObservations.hasSubscribers
      ? new ObservedPool(config)
      : new Pool(config);
  if (options.transactionDeadlineMs !== undefined)
    transactionDeadlines.set(
      pool,
      boundedInteger(options.transactionDeadlineMs, 10_000, 100, 600_000, "transactionDeadlineMs"),
    );
  if (options.preparedStatements) {
    pool.on("connect", (client) => installPreparedStatementCache(client));
  }
  if (queryObservations.hasSubscribers) {
    const poolName = config.application_name ?? "hoox";
    pool.on("connect", (client) => installQueryObserver(client, poolName));
  }
  // pg 的空闲连接错误若没有监听器会变成进程级未捕获错误；回调仍只收到脱敏后的稳定错误。
  pool.on("error", (error) => {
    options.onBackgroundError?.(mapPersistenceError(error, "PostgreSQL 后台连接"));
  });
  return pool;
}

// 去掉字符串、引号标识符和注释后仍出现非结尾分号，说明是多语句文本，不能作为预备语句。
function isSingleStatement(text: string): boolean {
  const stripped = text
    .replace(/'(?:[^']|'')*'/gu, "''")
    .replace(/"(?:[^"]|"")*"/gu, '""')
    .replace(/--[^\n]*/gu, "")
    .replace(/\/\*[\s\S]*?\*\//gu, "");
  return !/;\s*\S/u.test(stripped) && !stripped.includes("$$");
}

function preparedStatementName(text: string): string {
  return `hoox_${createHash("sha256").update(text, "utf8").digest("hex").slice(0, 40)}`;
}

/**
 * RLS 与多表连接让单条热路径查询的规划时间远高于执行时间（Demo 实测约 4.5ms 对 0.4ms）。
 * 预备语句在同一连接执行 5 次后切换到通用计划，后续调用跳过规划。名称由完整 SQL 文本
 * 派生，同名必然同文本；无参数、多语句、带回调或 Submittable 的调用保持原样。
 */
export function installPreparedStatementCache(client: PoolClient): void {
  const original = client.query.bind(client) as (...args: unknown[]) => unknown;
  const patched = (config: unknown, values?: unknown, callback?: unknown): unknown => {
    if (callback === undefined && typeof values !== "function") {
      if (
        typeof config === "string" &&
        Array.isArray(values) &&
        values.length > 0 &&
        isSingleStatement(config)
      ) {
        return original({ name: preparedStatementName(config), text: config, values });
      }
      if (
        values === undefined &&
        typeof config === "object" &&
        config !== null &&
        !("submit" in config) &&
        (config as { name?: unknown }).name === undefined
      ) {
        const query = config as { text?: unknown; values?: unknown };
        if (
          typeof query.text === "string" &&
          Array.isArray(query.values) &&
          query.values.length > 0 &&
          isSingleStatement(query.text)
        ) {
          return original({ ...query, name: preparedStatementName(query.text) });
        }
      }
    }
    return original(config, values, callback);
  };
  (client as unknown as { query: typeof patched }).query = patched;
}

export async function probePostgres(pool: Pool, expectedRuntimeRole?: string): Promise<void> {
  try {
    if (expectedRuntimeRole === undefined) {
      await pool.query("SELECT 1");
      return;
    }
    if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(expectedRuntimeRole)) {
      throw new TypeError("DATABASE_RUNTIME_ROLE 格式无效");
    }
    const result = await pool.query<{
      readonly current_user: string;
      readonly session_user: string;
      readonly rolsuper: boolean;
      readonly rolbypassrls: boolean;
    }>(
      `SELECT current_user,
              session_user,
              role.rolsuper,
              role.rolbypassrls
         FROM pg_roles AS role
        WHERE role.rolname = current_user`,
    );
    const role = result.rows[0];
    if (role?.current_user !== expectedRuntimeRole || role.session_user !== expectedRuntimeRole) {
      // 不泄漏真实连接角色，避免将部署拓扑或管理员误配带到日志/健康端点。
      throw new Error("POSTGRES_RUNTIME_ROLE_MISMATCH");
    }
    if (role.rolsuper || role.rolbypassrls) {
      // 即使名称正确，高权限属性仍可绕过 RLS；只公开稳定类别，不输出实际属性。
      throw new Error("POSTGRES_RUNTIME_ROLE_UNSAFE");
    }
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof Error &&
        (error.message === "POSTGRES_RUNTIME_ROLE_MISMATCH" ||
          error.message === "POSTGRES_RUNTIME_ROLE_UNSAFE"))
    ) {
      throw error;
    }
    throw mapPersistenceError(error, "PostgreSQL 启动探针");
  }
}

export interface TransactionOptions {
  readonly isolationLevel?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
  readonly readOnly?: boolean;
  /** 客户端侧事务截止时间；到期销毁连接，使静默网络断流不会永久占用连接池。 */
  readonly deadlineMs?: number;
}

/** 客户端侧事务截止到期；提交前失败时可由调用方按策略重试。 */
export class TransactionDeadlineExceededError extends PersistenceUnavailableCause {
  constructor() {
    super("POSTGRES_TRANSACTION_DEADLINE_EXCEEDED");
    this.name = "TransactionDeadlineExceededError";
  }
}

/**
 * COMMIT 已发出但客户端没有取得可判定响应。调用方必须按业务幂等键读回事实，禁止自动重试。
 * 该错误不暴露驱动原始消息。
 */
export class TransactionCommitUnknownError extends PersistenceOutcomeUnknownCause {
  constructor(options?: { readonly cause?: unknown }) {
    super("PostgreSQL COMMIT 结果未知", options);
    this.name = "TransactionCommitUnknownError";
  }
}

/** 这些 SQLSTATE 明确表示数据库拒绝提交；连接/协议/超时错误一律保守视为结果未知。 */
function commitWasDefinitelyRejected(error: unknown): boolean {
  const code = coercedPgErrorCode(error);
  return (
    code !== undefined &&
    (/^23/u.test(code) || /^25/u.test(code) || code === "40001" || code === "40P01")
  );
}

function asReleaseError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}

function discardClient(client: PoolClient, error: Error): void {
  const stream = (client as unknown as { connection?: { stream?: { destroy(): void } } }).connection
    ?.stream;
  // release(error) 先标记连接结束，避免关闭事件成为未处理错误；空闲连接还须强制断开，不能等待对端 FIN。
  client.release(error);
  stream?.destroy();
}

export async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const deadlineMs = options.deadlineMs ?? transactionDeadlines.get(pool);
  const isolation = options.isolationLevel ?? "READ COMMITTED";
  if (deadlineMs !== undefined && (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1))
    throw new TypeError("POSTGRES_TRANSACTION_DEADLINE_INVALID");
  if (!isolationLevels.has(isolation)) throw new TypeError("事务隔离级别不在运行时白名单中");
  let client: PoolClient | undefined;
  let releaseError: Error | undefined;
  let expired = false;
  let committing = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadlineError = new TransactionDeadlineExceededError();
  const deadline = new Promise<never>((_resolve, reject) => {
    if (deadlineMs === undefined) return;
    deadlineTimer = setTimeout(() => {
      expired = true;
      releaseError = deadlineError;
      reject(
        committing ? new TransactionCommitUnknownError({ cause: deadlineError }) : deadlineError,
      );
    }, deadlineMs);
  });
  const bounded = <Result>(pending: Promise<Result>): Promise<Result> =>
    deadlineMs === undefined ? pending : Promise.race([pending, deadline]);
  try {
    const connecting = pool
      .connect()
      .then((connected) => {
        // 池等待也受同一截止时间限制；迟到取得的连接不可交给已取消的事务。
        if (expired) {
          discardClient(connected, deadlineError);
          throw deadlineError;
        }
        return connected;
      })
      .catch((error: unknown) => {
        throw mapPersistenceError(error, "取得数据库连接");
      });
    client = await bounded(connecting);
    await bounded(
      client.query(
        `BEGIN ISOLATION LEVEL ${isolation}${options.readOnly === true ? " READ ONLY" : ""}`,
      ),
    );
    let result: T;
    try {
      result = await bounded(operation(client));
    } catch (operationError) {
      if (expired) throw operationError;
      try {
        await bounded(client.query("ROLLBACK"));
      } catch (rollbackError) {
        releaseError = asReleaseError(rollbackError, "数据库回滚失败");
      }
      throw operationError;
    }
    try {
      committing = true;
      await bounded(client.query("COMMIT"));
      return result;
    } catch (commitError) {
      committing = false;
      if (!expired && commitWasDefinitelyRejected(commitError)) {
        try {
          await bounded(client.query("ROLLBACK"));
        } catch (rollbackError) {
          releaseError = asReleaseError(rollbackError, "提交失败后的回滚失败");
        }
        throw commitError;
      }
      // 不能在未知连接上再发 ROLLBACK；COMMIT 可能已经成功，坏连接直接淘汰。
      releaseError = asReleaseError(commitError, "数据库 COMMIT 响应未知");
      throw commitError instanceof TransactionCommitUnknownError
        ? commitError
        : new TransactionCommitUnknownError({ cause: commitError });
    }
  } finally {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    if (client !== undefined) {
      if (releaseError !== undefined) discardClient(client, releaseError);
      else client.release(undefined);
    }
  }
}

export interface DatabaseTenantContext {
  readonly tenantId: string;
  readonly userId?: string;
}

export async function withTenantTransaction<T>(
  pool: Pool,
  context: DatabaseTenantContext,
  operation: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  return withTransaction(
    pool,
    async (client) => {
      // true 表示事务级配置，连接归还池中后不会遗留上一个租户的上下文。
      await client.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
        [context.tenantId, context.userId ?? ""],
      );
      return operation(client);
    },
    options,
  );
}

// 高并发突发时，不同租户的 SERIALIZABLE 事务可能因 PostgreSQL SSI 页级谓词锁触发 40001；
// 增加有界带抖动退避，避免重试同拍碰撞并防止误退化为重复 Attempt。
const transactionRetryDelaysMs = Object.freeze([5, 10, 20, 40, 80, 120, 180, 250]);

/** 调用方负责证明事务可完整重放；只重试 PostgreSQL 明确拒绝的提交。 */
export async function withRetriedTenantTransaction<T>(
  pool: Pool,
  context: DatabaseTenantContext,
  operation: (client: PoolClient) => Promise<T>,
  isolationLevel: NonNullable<TransactionOptions["isolationLevel"]>,
): Promise<T> {
  for (let retry = 0; ; retry += 1) {
    try {
      return await withTenantTransaction(pool, context, operation, { isolationLevel });
    } catch (error) {
      const retryDelay = transactionRetryDelaysMs[retry];
      const code = coercedPgErrorCode(error);
      if ((code === "40001" || code === "40P01") && retryDelay !== undefined) {
        const jitteredDelay = Math.max(1, Math.round(retryDelay * (0.5 + Math.random())));
        await new Promise<void>((resolve) => setTimeout(resolve, jitteredDelay));
        continue;
      }
      throw error;
    }
  }
}

/**
 * 仅供已经审计为可完整重放的事务显式选择；不会改变普通 withTenantTransaction 的一次性语义。
 * 只重试 PostgreSQL 已明确回滚的 serialization/deadlock，绝不重试 COMMIT 响应未知。
 */
export async function withRetriedSerializableTenantTransaction<T>(
  pool: Pool,
  context: DatabaseTenantContext,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return await withRetriedTenantTransaction(pool, context, operation, "SERIALIZABLE");
}

/** 仅供包含 fence 锁且已经审计为可完整重放的 REPEATABLE READ 读取显式选择。 */
export async function withRetriedRepeatableReadTenantTransaction<T>(
  pool: Pool,
  context: DatabaseTenantContext,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return await withRetriedTenantTransaction(pool, context, operation, "REPEATABLE READ");
}

export type { Pool, PoolClient } from "pg";
