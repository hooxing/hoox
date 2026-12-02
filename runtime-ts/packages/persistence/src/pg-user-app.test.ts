import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PgUserAppRepository, UserAppSettingsError } from "./pg-user-app.js";

const save = {
  enabled: true,
  agentDefinitionId: "agent_default",
  expectedGeneration: 0,
  requestId: "test-save",
};

describe("后台用户端设置错误边界", () => {
  it.each(["ECONNREFUSED", "55P03", "57014"])("将 %s 收敛为脱敏的依赖不可用", async (code) => {
    const driverError = Object.assign(new Error("postgres-driver-fixture"), { code });
    const pool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (text: string) => {
          if (text.includes("set_config")) throw driverError;
          return { rowCount: 0, rows: [] };
        }),
        release: vi.fn(),
      })),
    } as unknown as Pool;
    const repo = new PgUserAppRepository(pool);
    await expect(repo.read("user_operator")).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "读取用户端配置暂时不可用",
    });
    await expect(repo.save("user_operator", save)).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "保存用户端配置暂时不可用",
    });
  });

  it("保留事务内权限错误并回滚", async () => {
    const query = vi.fn(async (_text: string) => ({ rowCount: 0, rows: [] }));
    const pool = { connect: vi.fn(async () => ({ query, release: vi.fn() })) } as unknown as Pool;
    const repo = new PgUserAppRepository(pool);
    await expect(repo.read("user_viewer")).rejects.toBeInstanceOf(UserAppSettingsError);
    await expect(repo.save("user_viewer", save)).rejects.toMatchObject({ kind: "forbidden" });
    expect(query.mock.calls.filter(([sql]) => sql === "ROLLBACK")).toHaveLength(2);
  });
});
