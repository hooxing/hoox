import { EventEmitter } from "node:events";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { RUN_CANCEL_WAKE_CHANNEL, runEventWakeKey } from "./pg-run-event-wake.js";
import {
  type PgClaimedWorkerTenantAssignment,
  PgWorkerDispatchWakeListener,
  PgWorkerTenantAssignments,
  WORKER_DISPATCH_WAKE_CHANNEL,
} from "./pg-worker-tenant-assignment.js";

interface Statement {
  readonly sql: string;
  readonly values?: readonly unknown[];
}

class ScriptedAssignmentClient {
  readonly statements: Statement[] = [];
  releasedWith: unknown;

  constructor(
    private readonly mode:
      | "claim"
      | "claim-expired"
      | "settle-ready"
      | "settle-idle"
      | "settle-stale"
      | "settle-expired"
      | "wake"
      | "wake-empty"
      | "unused",
  ) {}

  async query(sql: string, values?: readonly unknown[]) {
    this.statements.push({ sql, ...(values === undefined ? {} : { values }) });
    if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("set_config('app.tenant_id'")) return { rows: [], rowCount: 1 };
    if (sql.includes("SELECT 1 FROM tenants"))
      return { rows: [], rowCount: this.mode === "wake-empty" ? 0 : 1 };
    if (sql.includes("RETURNING assignment.tenant_id,assignment.generation")) {
      const rows = [
        {
          tenant_id: "team-dynamic",
          generation: "7",
          claim_token: "tenant-assignment-token",
          was_expired: this.mode === "claim-expired",
        },
        {
          tenant_id: "other-dynamic",
          generation: "3",
          claim_token: "other-assignment-token",
          was_expired: false,
        },
      ].slice(0, Number(values?.[2]));
      return { rows, rowCount: rows.length };
    }
    if (sql.includes("SELECT 1 FROM worker_tenant_assignments")) {
      return this.mode === "settle-stale" || this.mode === "settle-expired"
        ? { rows: [], rowCount: 0 }
        : { rows: [{ "?column?": 1 }], rowCount: 1 };
    }
    if (sql.includes("min(candidate.next_attempt_at)")) {
      return {
        rows: [
          {
            next_attempt_at:
              this.mode === "settle-ready" ? new Date("2026-08-09T16:00:00.000Z") : null,
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes("UPDATE worker_tenant_assignments")) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO worker_tenant_assignments")) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  release(error?: unknown) {
    this.releasedWith = error;
  }
}

function poolFor(client: ScriptedAssignmentClient): Pool {
  return {
    query: client.query.bind(client),
    async connect() {
      return client;
    },
  } as unknown as Pool;
}

function storeFor(input: {
  readonly runtime?: ScriptedAssignmentClient;
  readonly coordinator?: ScriptedAssignmentClient;
}): PgWorkerTenantAssignments {
  return new PgWorkerTenantAssignments({
    runtime: poolFor(input.runtime ?? new ScriptedAssignmentClient("unused")),
    coordinator: poolFor(input.coordinator ?? new ScriptedAssignmentClient("unused")),
  });
}

const assignment = Object.freeze({
  tenantId: "team-dynamic",
  generation: 7,
  claimToken: "tenant-assignment-token",
  workerId: "worker-dynamic",
}) satisfies PgClaimedWorkerTenantAssignment;

describe("PostgreSQL 动态 Worker Tenant 调度", () => {
  it("空安装尚无兼容 Tenant 时不创建 assignment", async () => {
    const client = new ScriptedAssignmentClient("wake-empty");
    await storeFor({ runtime: client, coordinator: new ScriptedAssignmentClient("unused") }).wake(
      "tenant_missing",
    );
    expect(
      client.statements.some(({ sql }) => sql.includes("INSERT INTO worker_tenant_assignments")),
    ).toBe(false);
  });
  it("跨 Tenant 只领取控制面租约，并以数据库时钟和 SKIP LOCKED 保持公平竞争", async () => {
    const coordinator = new ScriptedAssignmentClient("claim");
    const runtime = new ScriptedAssignmentClient("unused");
    const store = storeFor({ runtime, coordinator });

    await expect(
      store.claim({ workerId: "worker-dynamic", leaseMilliseconds: 30_000 }),
    ).resolves.toMatchObject({
      tenantId: "team-dynamic",
      generation: 7,
      workerId: "worker-dynamic",
    });

    expect(coordinator.statements).toHaveLength(1);
    const [claiming] = coordinator.statements;
    expect(runtime.statements).toEqual([]);
    expect(
      coordinator.statements.some((statement) =>
        statement.sql.includes("set_config('app.worker_id'"),
      ),
    ).toBe(false);
    expect(claiming?.values).toEqual(["worker-dynamic", 30_000, 1]);
    expect(claiming?.sql).toMatch(
      /ORDER BY was_expired DESC,eligible_at,updated_at,tenant_id\s+LIMIT \$3 FOR UPDATE SKIP LOCKED/u,
    );
    expect(claiming?.sql).toMatch(
      /FROM claimed\s+ORDER BY was_expired DESC,eligible_at,updated_at,tenant_id$/u,
    );
    expect(claiming?.sql).toContain("next_attempt_at");
    expect(claiming?.sql).toContain(
      "selected.was_expired,selected.eligible_at,selected.updated_at",
    );
    expect(claiming?.sql).not.toContain("run_dispatch_outbox");
    expect(claiming?.sql).toContain("generation=assignment.generation+1");
    expect(claiming?.sql).toContain("gen_random_uuid()");
    expect(claiming?.sql).toContain("clock_timestamp()");
    await expect(
      store.claimBatch({ workerId: "worker-dynamic", leaseMilliseconds: 30_000, limit: 2 }),
    ).resolves.toEqual([
      assignment,
      {
        tenantId: "other-dynamic",
        generation: 3,
        claimToken: "other-assignment-token",
        workerId: "worker-dynamic",
      },
    ]);

    const expiredStore = storeFor({
      runtime,
      coordinator: new ScriptedAssignmentClient("claim-expired"),
    });
    await expect(
      expiredStore.claimBatch({ workerId: "worker-dynamic", leaseMilliseconds: 30_000, limit: 2 }),
    ).resolves.toEqual([
      { ...assignment, recovered: true },
      {
        tenantId: "other-dynamic",
        generation: 3,
        claimToken: "other-assignment-token",
        workerId: "worker-dynamic",
      },
    ]);
  });

  it("settle 回到 Tenant RLS 内计算下一次 dispatch，并保留租约栅栏", async () => {
    const client = new ScriptedAssignmentClient("settle-ready");
    const coordinator = new ScriptedAssignmentClient("unused");
    const store = storeFor({ runtime: client, coordinator });

    await expect(store.settle(assignment)).resolves.toBe(true);

    const tenantContextIndex = client.statements.findIndex((statement) =>
      statement.sql.includes("set_config('app.tenant_id'"),
    );
    const outboxIndex = client.statements.findIndex((statement) =>
      statement.sql.includes("FROM run_dispatch_outbox outbox"),
    );
    const update = client.statements.find(
      (statement) =>
        statement.sql.includes("UPDATE worker_tenant_assignments") &&
        statement.sql.includes("next_attempt_at=COALESCE"),
    );
    expect(tenantContextIndex).toBeGreaterThanOrEqual(0);
    expect(outboxIndex).toBeGreaterThan(tenantContextIndex);
    expect(coordinator.statements).toEqual([]);
    const pending = client.statements.find((statement) =>
      statement.sql.includes("FROM run_dispatch_outbox outbox"),
    );
    expect(pending?.sql).toContain("greatest(");
    expect(pending?.sql).toContain("statement_timestamp()");
    expect(pending?.sql).toContain("FROM memory_ingestion_outbox memory");
    expect(pending?.sql).toContain("FROM thread_title_generation_outbox title");
    expect(pending?.sql).toContain("title.tenant_id=$1");
    expect(pending?.sql).toContain("title.claim_expires_at");
    expect(pending?.sql).toContain("tenant.kind='team' AND NOT feature.teams");
    expect(pending?.sql).toContain("statement_timestamp()+interval '1 minute'");
    expect(update?.values?.slice(0, 5)).toEqual([
      assignment.tenantId,
      assignment.generation,
      assignment.claimToken,
      assignment.workerId,
      "ready",
    ]);
  });

  it("没有后续 dispatch 时进入 idle，过期旧 generation 的 settle 是安全 no-op", async () => {
    const idleClient = new ScriptedAssignmentClient("settle-idle");
    await expect(storeFor({ runtime: idleClient }).settle(assignment)).resolves.toBe(true);
    const idleUpdate = idleClient.statements.find(
      (statement) =>
        statement.sql.includes("UPDATE worker_tenant_assignments") &&
        statement.sql.includes("next_attempt_at=COALESCE"),
    );
    expect(idleUpdate?.values?.[4]).toBe("idle");

    const staleClient = new ScriptedAssignmentClient("settle-stale");
    await expect(storeFor({ runtime: staleClient }).settle(assignment)).resolves.toBe(false);
    expect(
      staleClient.statements.some((statement) =>
        statement.sql.includes("FROM run_dispatch_outbox outbox"),
      ),
    ).toBe(false);

    const expiredClient = new ScriptedAssignmentClient("settle-expired");
    await expect(storeFor({ runtime: expiredClient }).settle(assignment)).resolves.toBe(false);
    const leaseFence = expiredClient.statements.find((statement) =>
      statement.sql.includes("SELECT 1 FROM worker_tenant_assignments"),
    );
    expect(leaseFence?.sql).toContain("lease_expires_at>=clock_timestamp()");
    expect(
      expiredClient.statements.some((statement) =>
        statement.sql.includes("FROM run_dispatch_outbox outbox"),
      ),
    ).toBe(false);
  });

  it("durable dispatch 可在当前 Tenant 事务内幂等唤醒被领取或 idle 的控制面行", async () => {
    const client = new ScriptedAssignmentClient("wake");
    const coordinator = new ScriptedAssignmentClient("unused");
    await storeFor({ runtime: client, coordinator }).wake("team-dynamic");

    const wake = client.statements.find((statement) =>
      statement.sql.includes("INSERT INTO worker_tenant_assignments"),
    );
    expect(wake?.sql).toContain("ON CONFLICT (tenant_id) DO UPDATE");
    expect(wake?.sql).toContain("WHEN worker_tenant_assignments.state='claimed' THEN 'claimed'");
    expect(wake?.sql).toContain("LEAST(");
    expect(wake?.values).toEqual(["team-dynamic", expect.any(Date)]);
    const notification = client.statements.find((statement) => statement.sql.includes("pg_notify"));
    expect(notification?.values).toEqual([WORKER_DISPATCH_WAKE_CHANNEL]);
    expect(client.statements.indexOf(notification as Statement)).toBeGreaterThan(
      client.statements.indexOf(wake as Statement),
    );
    expect(coordinator.statements).toEqual([]);
  });

  it("监听事务提交后的无载荷通知并在关闭时释放独占连接", async () => {
    class ListenerClient extends EventEmitter {
      readonly statements: string[] = [];
      released = false;

      async query(sql: string) {
        this.statements.push(sql);
        return { rows: [], rowCount: 0 };
      }

      release() {
        this.released = true;
      }
    }

    const client = new ListenerClient();
    const pool = { connect: async () => client } as unknown as Pool;
    expect(() => new PgWorkerDispatchWakeListener(pool, 99)).toThrow(
      new TypeError("Worker dispatch 监听重连间隔无效"),
    );
    const listener = new PgWorkerDispatchWakeListener(pool, 100);
    const wake = vi.fn();
    listener.start(wake);
    await vi.waitFor(() =>
      expect(client.statements).toContain(`LISTEN ${WORKER_DISPATCH_WAKE_CHANNEL}`),
    );

    client.emit("notification", { channel: "unrelated", payload: "" });
    client.emit("notification", { channel: WORKER_DISPATCH_WAKE_CHANNEL, payload: "" });
    expect(wake).toHaveBeenCalledOnce();

    await listener.close();
    expect(client.statements).toContain(`UNLISTEN ${WORKER_DISPATCH_WAKE_CHANNEL}`);
    expect(client.released).toBe(true);
  });

  it("共用同一监听连接订阅取消唤醒通道并在建连后触发补查", async () => {
    class ListenerClient extends EventEmitter {
      readonly statements: string[] = [];
      released = false;

      async query(sql: string) {
        this.statements.push(sql);
        return { rows: [], rowCount: 0 };
      }

      release() {
        this.released = true;
      }
    }

    const client = new ListenerClient();
    const pool = { connect: async () => client } as unknown as Pool;
    const listener = new PgWorkerDispatchWakeListener(pool, 100);
    const wake = vi.fn();
    const onCancelWake = vi.fn();
    const onReconnect = vi.fn();
    listener.start(wake, { onCancelWake, onReconnect });
    await vi.waitFor(() => {
      expect(client.statements).toContain(`LISTEN ${WORKER_DISPATCH_WAKE_CHANNEL}`);
      expect(client.statements).toContain(`LISTEN ${RUN_CANCEL_WAKE_CHANNEL}`);
    });
    expect(onReconnect).toHaveBeenCalledOnce();

    const key = runEventWakeKey("tenant_a", "run_1");
    client.emit("notification", { channel: RUN_CANCEL_WAKE_CHANNEL, payload: key });
    expect(onCancelWake).toHaveBeenCalledExactlyOnceWith(key);
    expect(wake).not.toHaveBeenCalled();

    await listener.close();
    expect(client.statements).toContain(`UNLISTEN ${RUN_CANCEL_WAKE_CHANNEL}`);
    expect(client.released).toBe(true);
  });

  it("拒绝无界租约与空 Worker 身份", async () => {
    const store = storeFor({ coordinator: new ScriptedAssignmentClient("claim") });
    await expect(store.claim({ workerId: " ", leaseMilliseconds: 30_000 })).rejects.toThrow(
      "workerId",
    );
    await expect(store.claim({ workerId: "worker", leaseMilliseconds: 999 })).rejects.toThrow(
      "lease",
    );
  });
});
