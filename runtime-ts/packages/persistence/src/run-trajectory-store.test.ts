import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { RunTrajectoryCipher } from "./run-trajectory-cipher.js";
import {
  PgRunTrajectoryStore,
  RUN_TRAJECTORY_PAGE_BYTE_BUDGET,
  type RunTrajectoryEventInput,
} from "./run-trajectory-store.js";

function poolFixture(query: (sql: string, values?: readonly unknown[]) => Promise<unknown>) {
  const client = {
    query: vi.fn(async (sql: string, values?: readonly unknown[]) => {
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK")
        return { rowCount: null, rows: [] };
      if (sql.includes("set_config('app.tenant_id'")) return { rowCount: null, rows: [] };
      return (await query(sql, values)) as never;
    }),
    release: vi.fn(),
  };
  return { pool: { connect: async () => client } as unknown as Pool, client };
}

const event: RunTrajectoryEventInput = {
  context: {
    tenantId: "tenant_a",
    threadId: "thread_a",
    runId: "run_a",
    attemptId: "attempt_a",
  },
  event: {
    schemaVersion: 1,
    sequence: 1,
    occurredAt: "2026-11-22T00:00:00.000Z",
    monotonicOffsetMs: 0,
    source: "pi",
    type: "turn_start",
    event: { type: "turn_start" },
  },
};

const cipher = new RunTrajectoryCipher(randomBytes(32).toString("hex"));
const large = { ...event, event: { ...event.event, event: "x".repeat(65536) } };

describe("PgRunTrajectoryStore", () => {
  it("按对象存储上限检查 UTF-8 字节，超限时在登记和重试前报告缺口", async () => {
    const { pool } = poolFixture(async () => ({ rowCount: 1, rows: [] }));
    const connect = vi.spyOn(pool, "connect");
    const persistTrace = vi.fn().mockResolvedValue({ outcome: "conflict" });
    const maxBlobSizeBytes = Buffer.byteLength(JSON.stringify(large.event));
    const store = new PgRunTrajectoryStore(pool, { maxBlobSizeBytes } as never, { persistTrace });
    const oversized = { ...large.event, event: `${large.event.event.slice(2)}文` };
    await expect(store.persist({ ...large, event: oversized })).rejects.toMatchObject({
      code: "CONSTRAINT_VIOLATION",
    });
    expect(connect).not.toHaveBeenCalled();
    expect(persistTrace).not.toHaveBeenCalled();
    await expect(store.persist(large)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(persistTrace).toHaveBeenCalledOnce();
  });

  it("按序列化后的 UTF-8 字节分流，64 KiB 含边界与索引一同提交，绑定参数不含明文", async () => {
    const marker = "仅限轨迹正文";
    const base = { ...event.event, event: marker };
    const text = marker + "a".repeat(65536 - Buffer.byteLength(JSON.stringify(base)));
    const { pool, client } = poolFixture(async () => ({ rowCount: 1, rows: [] }));
    const persistTrace = vi.fn().mockResolvedValue({ outcome: "conflict" });
    const store = new PgRunTrajectoryStore(pool, {} as never, { persistTrace }, { cipher });
    await store.persist({ ...event, event: { ...base, event: text } });
    expect(persistTrace).not.toHaveBeenCalled();
    const calls = client.query.mock.calls;
    expect(calls.map(([sql]) => sql.split(" ")[0])).toEqual([
      "BEGIN",
      "SELECT",
      "INSERT",
      "INSERT",
      "COMMIT",
    ]);
    expect(JSON.stringify(calls)).not.toContain(marker);
    const ciphertext = calls[3]?.[1]?.[5];
    expect(
      Buffer.isBuffer(ciphertext) &&
        ciphertext[0] === 1 &&
        ciphertext.length < 65536 + 29 &&
        !ciphertext.includes(marker),
    ).toBe(true);
    await expect(
      store.persist({ ...event, event: { ...base, event: text + "x" } }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(persistTrace).toHaveBeenCalledOnce();
    expect(persistTrace.mock.calls[0]?.[0].body.byteLength).toBe(65537);
  });

  it("压缩加密失败时未借用数据库连接，也不泄露底层错误", async () => {
    const { pool } = poolFixture(async () => ({ rowCount: 1, rows: [] }));
    const connect = vi.spyOn(pool, "connect");
    const failing = new RunTrajectoryCipher(randomBytes(32).toString("hex"));
    vi.spyOn(failing, "encrypt").mockImplementation(() => {
      throw new Error("仅限诊断");
    });
    const store = new PgRunTrajectoryStore(pool, {} as never, undefined, { cipher: failing });
    await expect(store.persist(event)).rejects.toThrow(/^运行轨迹写入失败$/);
    expect(connect).not.toHaveBeenCalled();
  });

  it("序列化失败只返回固定分类", async () => {
    const { pool } = poolFixture(vi.fn());
    const value = {
      toJSON() {
        throw new Error("正文片段");
      },
    };
    await expect(
      new PgRunTrajectoryStore(pool, {} as never, undefined, { cipher }).persist({
        ...event,
        event: { ...event.event, event: value },
      }),
    ).rejects.toThrow(/^运行轨迹正文无法序列化$/);
  });

  it("短正文和不可压缩正文原样加密，达到阈值才尝试压缩", () => {
    const id = Buffer.from("attempt-1");
    for (const body of [Buffer.alloc(2047), randomBytes(65536)]) {
      const sealed = cipher.encrypt(body, id);
      expect(sealed[0]).toBe(0);
      expect(sealed.length).toBe(body.length + 29);
      expect(cipher.decrypt(sealed, id, body.length).equals(body)).toBe(true);
      expect(() => cipher.decrypt(sealed, id, body.length + 1)).toThrow(/^运行轨迹正文认证失败$/);
    }
    expect(cipher.encrypt(Buffer.alloc(2048), id)[0]).toBe(1);
    expect(() => cipher.encrypt(Buffer.alloc(65537), id)).toThrow(/^运行轨迹正文长度无效$/);
  });

  it("压缩正文绑定格式标记，输出以索引大小和 64 KiB 为上限，长度不符即拒绝", () => {
    const id = Buffer.from("attempt-1");
    const body = Buffer.alloc(65536, 65);
    const sealed = cipher.encrypt(body, id);
    expect(sealed[0]).toBe(1);
    expect(cipher.decrypt(sealed, id, body.length).equals(body)).toBe(true);
    for (const size of [0, NaN, 65535, 65537, 1.5]) {
      expect(() => cipher.decrypt(sealed, id, size)).toThrow(/^运行轨迹正文认证失败$/);
    }
    const shorter = cipher.encrypt(body.subarray(0, 4096), id);
    expect(() => cipher.decrypt(shorter, id, 4097)).toThrow(/^运行轨迹正文认证失败$/);
    // 伪装成未压缩正文并同步修改登记长度，单靠长度检查无法发现。
    sealed[0] = 0;
    expect(() => cipher.decrypt(sealed, id, sealed.length - 29)).toThrow(/^运行轨迹正文认证失败$/);
  });

  it("明文、错误密钥和错位密文均不能通过认证，错误不含正文", () => {
    const plain = Buffer.from("仅限诊断");
    const id = Buffer.from("attempt-1");
    const encrypted = cipher.encrypt(plain, id);
    expect(cipher.decrypt(encrypted, id, plain.length)).toEqual(plain);
    expect(() => cipher.decrypt(encrypted, Buffer.from("attempt-2"), plain.length)).toThrow(
      /^运行轨迹正文认证失败$/,
    );
    expect(() =>
      new RunTrajectoryCipher(randomBytes(32).toString("hex")).decrypt(encrypted, id, plain.length),
    ).toThrow(/^运行轨迹正文认证失败$/);
    expect(() => cipher.decrypt(plain, id, plain.length)).toThrow(/^运行轨迹正文认证失败$/);
    encrypted.writeUInt8(encrypted.readUInt8(13) ^ 1, 13);
    expect(() => cipher.decrypt(encrypted, id, plain.length)).toThrow(/^运行轨迹正文认证失败$/);
  });

  it.each(["40001", "40P01", "ECONNRESET"])("暂时错误 %s 回滚后复用相同键和摘要", async (code) => {
    const keys: unknown[] = [];
    const { pool } = poolFixture(async (sql, values) => {
      if (sql.startsWith("INSERT INTO run_trajectory_entries")) {
        keys.push(values);
        if (keys.length === 1) throw Object.assign(new Error("driver"), { code });
      }
      return { rowCount: 1, rows: [] };
    });
    await new PgRunTrajectoryStore(pool, {} as never, undefined, { cipher }).persist(event);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toEqual(keys[0]);
  });

  it.each(["42501", "28000", "23505"])("权限或冲突 %s 不重试，不输出驱动详情", async (code) => {
    const fail = vi.fn().mockRejectedValue(Object.assign(new Error("仅限诊断"), { code }));
    const { pool } = poolFixture(fail);
    await expect(
      new PgRunTrajectoryStore(pool, {} as never, undefined, { cipher }).persist(event),
    ).rejects.toThrow(/^运行轨迹写入(失败|发生并发冲突)$/);
    expect(fail).toHaveBeenCalledOnce();
  });

  it("取消后停止退避，遭拒绝的对象写入也不重试", async () => {
    const { pool } = poolFixture(async () => ({ rowCount: 1, rows: [] }));
    const controller = new AbortController();
    const persistTrace = vi
      .fn()
      .mockImplementationOnce(async () => {
        controller.abort();
        return { outcome: "unknown" };
      })
      .mockResolvedValue({ outcome: "unavailable", retryable: false });
    const store = new PgRunTrajectoryStore(pool, {} as never, { persistTrace });
    await expect(store.persist(large, { signal: controller.signal })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    await expect(store.persist(large)).rejects.toMatchObject({ code: "UNEXPECTED" });
    expect(persistTrace).toHaveBeenCalledTimes(2);
  });

  it("旧的小对象已提交则直接返回，pending 仍恢复同一个对象", async () => {
    let status = "stored";
    let sha256: unknown;
    const { pool } = poolFixture(async (sql, values) => {
      if (sql.startsWith("INSERT INTO run_trajectory_entries")) {
        sha256 = values?.[11];
        return { rowCount: 0, rows: [] };
      }
      if (sql.startsWith("SELECT sha256"))
        return { rowCount: 1, rows: [{ sha256, persistence_status: status }] };
      throw new Error("不应插入内联正文");
    });
    const persistTrace = vi.fn().mockResolvedValue({ outcome: "conflict" });
    const store = new PgRunTrajectoryStore(pool, {} as never, { persistTrace }, { cipher });
    await store.persist(event);
    expect(persistTrace).not.toHaveBeenCalled();
    status = "pending";
    await expect(store.persist(event)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(persistTrace).toHaveBeenCalledOnce();
  });

  it("对象不可用时保留未终结的恢复锚点，不抛出正文或凭据", async () => {
    const queries: string[] = [];
    const { pool } = poolFixture(async (sql) => {
      queries.push(sql);
      return { rowCount: 1, rows: [] };
    });
    const traceBlobs = { persistTrace: vi.fn(async () => ({ outcome: "unavailable" as const })) };
    const store = new PgRunTrajectoryStore(pool, {} as never, traceBlobs);
    await expect(store.persist(large)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(traceBlobs.persistTrace).toHaveBeenCalledTimes(4);
    expect(queries.some((sql) => sql.includes("persistence_status='unavailable'"))).toBe(false);
  });

  it("对象写入结果未知时保留 pending operation 作为恢复锚点", async () => {
    const queries: string[] = [];
    const { pool } = poolFixture(async (sql) => {
      queries.push(sql);
      return { rowCount: 1, rows: [] };
    });
    const traceBlobs = { persistTrace: vi.fn(async () => ({ outcome: "unknown" as const })) };
    const store = new PgRunTrajectoryStore(pool, {} as never, traceBlobs);
    await expect(store.persist(large)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(queries.some((sql) => sql.includes("persistence_status='unavailable'"))).toBe(false);
  });

  it("同一子 Agent 不同 followUp Session 的同序号事件使用不同索引与 Blob 幂等键", async () => {
    const inserts: { values?: readonly unknown[]; sql: string }[] = [];
    const { pool } = poolFixture(async (sql, values) => {
      if (sql.startsWith("INSERT INTO run_trajectory_entries"))
        inserts.push({ sql, ...(values === undefined ? {} : { values }) });
      return { rowCount: 1, rows: [] };
    });
    const traceBlobs = {
      persistTrace: vi.fn(
        async (input: { idempotencyKey: string; body: Buffer; sha256: string }) => ({
          outcome: "persisted" as const,
          referenceId: `reference-${traceBlobs.persistTrace.mock.calls.length}`,
          blob: { size: input.body.byteLength, sha256: input.sha256 },
        }),
      ),
    };
    const store = new PgRunTrajectoryStore(pool, {} as never, traceBlobs as never);
    for (const agentTurnId of ["turn-first", "turn-follow-up"]) {
      await store.persist({
        ...large,
        context: { ...event.context, agentThreadId: "child-a", agentTurnId },
      });
    }
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.values?.[5]).toBe("turn-first");
    expect(inserts[1]?.values?.[5]).toBe("turn-follow-up");
    const keys = traceBlobs.persistTrace.mock.calls.map(([input]) => input.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    expect(keys[0]).toMatch(/^run-trajectory:[0-9a-f]{64}$/u);
    expect(keys[1]).toMatch(/^run-trajectory:[0-9a-f]{64}$/u);
  });

  it("保留期清理只删除到期索引并回收对应 Blob", async () => {
    const statements: string[] = [];
    const { pool } = poolFixture(async (sql) => {
      statements.push(sql);
      if (sql.startsWith("SELECT entry.tenant_id")) {
        return {
          rowCount: 1,
          rows: [
            {
              tenant_id: "tenant_a",
              attempt_id: "attempt_a",
              agent_thread_id: "",
              sequence: "1",
              persistence_status: "stored",
              blob_reference_id: "reference_a",
              sha256: "a".repeat(64),
              size: "10",
              blob_media_type: "application/json",
              incarnation_id: "incarnation_a",
              physical_object_key: "trace/object-a",
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const gc = { collectIfUnreachable: vi.fn(async () => "deleted" as const) };
    const store = new PgRunTrajectoryStore(pool, {} as never, undefined, { gc });
    await expect(store.cleanupExpired("tenant_a")).resolves.toBe(1);
    expect(gc.collectIfUnreachable).toHaveBeenCalledWith(
      { tenantId: "tenant_a" },
      expect.objectContaining({ purpose: "trace", sha256: "a".repeat(64) }),
    );
    expect(statements.find((sql) => sql.startsWith("SELECT entry.tenant_id"))).toContain(
      "GREATEST(entry.expires_at,entry.updated_at)<=statement_timestamp()",
    );
  });

  it("对象删除失败时保留索引，后续 Scheduler 批次可重试", async () => {
    const { pool, client } = poolFixture(async (sql) => {
      if (sql.startsWith("SELECT entry.tenant_id")) {
        return {
          rowCount: 1,
          rows: [
            {
              tenant_id: "tenant_a",
              attempt_id: "attempt_a",
              agent_thread_id: "",
              sequence: "1",
              persistence_status: "stored",
              blob_reference_id: "reference_a",
              sha256: "b".repeat(64),
              size: "10",
              blob_media_type: "application/json",
              incarnation_id: "incarnation_b",
              physical_object_key: "trace/object-b",
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const gc = {
      collectIfUnreachable: vi
        .fn<() => Promise<"deleted">>()
        .mockRejectedValueOnce(new Error("object delete failed"))
        .mockResolvedValue("deleted"),
    };
    const store = new PgRunTrajectoryStore(pool, {} as never, undefined, { gc });
    await expect(store.cleanupExpired("tenant_a")).rejects.toThrow("object delete failed");
    expect(
      client.query.mock.calls.some(([sql]) =>
        String(sql).startsWith("DELETE FROM run_trajectory_entries"),
      ),
    ).toBe(false);
    await expect(store.cleanupExpired("tenant_a")).resolves.toBe(1);
    expect(gc.collectIfUnreachable).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    "pending 恢复先绑定再释放；绑定未命中时不重试（命中 %s）",
    async (matches) => {
      const operations: string[] = [];
      const { pool } = poolFixture(async (sql) => {
        if (sql.startsWith("SELECT entry.tenant_id")) {
          operations.push("select");
          if (operations.length > 1) throw new Error("重复选择过期行");
          return {
            rows: [
              {
                attempt_id: "attempt_a",
                sequence: "1",
                agent_thread_id: "",
                persistence_status: "pending",
                blob_reference_id: null,
                blob_operation_id: "trace-operation",
                sha256: "c".repeat(64),
                size: "10",
              },
            ],
          };
        }
        if (sql.startsWith("UPDATE run_trajectory_entries SET updated_at")) {
          operations.push("defer");
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("UPDATE run_trajectory_entries")) {
          operations.push("bind");
          return {
            rows: matches
              ? [
                  {
                    blob_reference_id: "reference_a",
                    blob_media_type: "application/json",
                    incarnation_id: "incarnation_a",
                    physical_object_key: "trace/object-a",
                  },
                ]
              : [],
          };
        }
        operations.push(sql.startsWith("UPDATE blob_references") ? "release" : "delete");
        return { rowCount: 1, rows: [] };
      });
      const store = new PgRunTrajectoryStore(pool, {} as never, undefined, {
        gc: {
          collectIfUnreachable: async () => {
            operations.push("gc");
            return "deleted";
          },
        },
        retentionRecovery: {
          recoverForRetention: async () => {
            operations.push("recover");
            return "completed";
          },
        },
      });
      await expect(store.cleanupExpired("tenant_a", 1)).resolves.toBe(matches ? 1 : 0);
      expect(operations).toEqual([
        "select",
        "recover",
        "bind",
        ...(matches ? ["release", "gc", "delete"] : ["defer"]),
      ]);
    },
  );

  it("大于页预算的事件返回有界占位符且不下载正文", async () => {
    const { pool } = poolFixture(async (sql) => {
      if (sql.startsWith("SELECT sequence")) {
        return {
          rowCount: 1,
          rows: [
            {
              sequence: "1",
              agent_thread_id: "",
              source: "pi",
              event_type: "large_event",
              occurred_at: new Date("2026-11-22T00:00:00.000Z"),
              monotonic_offset_ms: 1,
              sha256: "d".repeat(64),
              size: String(RUN_TRAJECTORY_PAGE_BYTE_BUDGET + 1),
              blob_media_type: "application/json",
              incarnation_id: "incarnation_large",
              physical_object_key: "trace/large",
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    });
    const blobs = { getBytes: vi.fn() };
    const store = new PgRunTrajectoryStore(pool, blobs as never, undefined);
    await expect(
      store.readPage({
        actorUserId: "user_admin",
        auditId: "audit_large",
        tenantId: "tenant_a",
        runId: "run_a",
        attemptId: "attempt_a",
        limit: 50,
      }),
    ).resolves.toMatchObject({
      hasMore: true,
      records: [{ truncated: true, event: { $cubeInternalType: "truncated" } }],
    });
    expect(blobs.getBytes).not.toHaveBeenCalled();
  });
});
