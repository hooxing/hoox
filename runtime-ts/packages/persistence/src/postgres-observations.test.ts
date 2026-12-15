import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createPostgresPool } from "./postgres.js";

describe("PostgreSQL 查询类别观测", () => {
  it("仅在有订阅者时按静态类别上报查询耗时且不泄漏 SQL 或参数", async () => {
    const events: Array<Record<string, unknown>> = [];
    const listener = (message: unknown) => {
      events.push(message as Record<string, unknown>);
    };
    subscribe("hoox.postgres.query", listener);
    const pool = createPostgresPool({
      connectionString: "postgresql://bench:placeholder@127.0.0.1:5432/bench",
      applicationName: "hoox-obs-test",
    });
    try {
      const rawQuery = vi.fn((..._args: unknown[]) => Promise.resolve({ rows: [], rowCount: 0 }));
      const client = { query: rawQuery } as unknown as PoolClient;
      pool.emit("connect", client);
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("UPDATE run_claims SET expires_at = now() WHERE tenant_id = $1", [
        "secret-tenant-token",
      ]);
      await client.query("SELECT status FROM runs WHERE tenant_id = $1 AND id = $2", ["t1", "r1"]);
      await client.query("INSERT INTO run_events (id) VALUES ($1)", ["e1"]);
      await client.query("SELECT * FROM run_events WHERE run_id = $1", ["r1"]);
      await client.query("SELECT * FROM api_keys WHERE key_hash = $1", ["secret-hash"]);

      expect(events.map((event) => event.category)).toEqual([
        "tx_control",
        "heartbeat_renew",
        "cancel_check",
        "run_events_write",
        "run_events_read",
        "auth_lookup",
      ]);
      for (const event of events) {
        expect(event.name).toBe("hoox-obs-test");
        expect(event.outcome).toBe("ok");
        expect(typeof event.durationMs).toBe("number");
      }
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("secret-tenant-token");
      expect(serialized).not.toContain("secret-hash");
      expect(serialized).not.toContain("UPDATE run_claims");
    } finally {
      unsubscribe("hoox.postgres.query", listener);
      await pool.end();
    }
  });

  it("无订阅者时不包装物理连接的 query 方法", async () => {
    const pool = createPostgresPool({
      connectionString: "postgresql://bench:placeholder@127.0.0.1:5432/bench",
      applicationName: "hoox-obs-off",
    });
    try {
      const rawQuery = vi.fn((..._args: unknown[]) => Promise.resolve({ rows: [], rowCount: 0 }));
      const client = { query: rawQuery } as unknown as PoolClient;
      pool.emit("connect", client);
      expect(client.query).toBe(rawQuery);
    } finally {
      await pool.end();
    }
  });
});
