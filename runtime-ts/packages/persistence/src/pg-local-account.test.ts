import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { PgLocalAccountRepository } from "./pg-local-account.js";

class SessionClient {
  readonly statements: string[] = [];

  constructor(private readonly registrationError?: unknown) {}

  async query(
    sql: string,
  ): Promise<{ readonly rows: readonly unknown[]; readonly rowCount: number }> {
    this.statements.push(sql.replace(/\s+/gu, " ").trim());
    if (sql.includes("INSERT INTO user_accounts") && this.registrationError !== undefined) {
      throw this.registrationError;
    }
    return { rows: [], rowCount: 0 };
  }

  release(): void {}
}

describe("PostgreSQL 本地账号会话", () => {
  it.each([
    { error: Object.assign(new Error("模拟驱动细节"), { code: "23505" }), outcome: "conflict" },
    { error: Object.create({ code: "23505" }) as unknown, outcome: "conflict" },
    { error: { code: "23503" }, outcome: "CONSTRAINT_VIOLATION" },
    { error: { code: 23505 }, outcome: "UNEXPECTED" },
    { error: { cause: { code: "23505" } }, outcome: "UNEXPECTED" },
  ])("注册只将顶层字符串唯一冲突码作为竞争结果：$outcome", async ({ error, outcome }) => {
    const client = new SessionClient(error);
    const pool = { connect: async () => client } as unknown as Pool;
    const result = new PgLocalAccountRepository(pool).register({
      userId: "user_local",
      personalTenantId: "tenant_local",
      email: "fixture@example.invalid",
      displayName: "测试账号",
      passwordAlgorithm: "scrypt-v1",
      passwordSalt: new Uint8Array(16),
      passwordHash: new Uint8Array(32),
      membershipId: "member_local",
      sessionTokenDigest: "a".repeat(64),
      createdAt: "2026-08-16T08:00:00.000Z",
      sessionExpiresAt: "2026-09-15T08:00:00.000Z",
    });

    if (outcome === "conflict") await expect(result).resolves.toBe(outcome);
    else await expect(result).rejects.toMatchObject({ code: outcome });
    expect(client.statements.at(-1)).toBe("ROLLBACK");
  });

  it("登录和账号资料读取只接受 active 用户", async () => {
    const client = new SessionClient();
    const pool = { connect: async () => client } as unknown as Pool;
    const repository = new PgLocalAccountRepository(pool);

    await repository.findByNormalizedEmail("user@example.com");

    expect(client.statements.some((statement) => statement.includes("status='active'"))).toBe(true);
  });

  it("在同一事务中分别发送过期清理与会话插入，避免参数化多命令失败", async () => {
    const client = new SessionClient();
    const pool = { connect: async () => client } as unknown as Pool;
    const repository = new PgLocalAccountRepository(pool);

    await repository.createSession({
      tokenDigest: "a".repeat(64),
      userId: "user_local",
      personalTenantId: "tenant_local",
      createdAt: "2026-08-16T08:00:00.000Z",
      expiresAt: "2026-09-15T08:00:00.000Z",
    });

    const businessStatements = client.statements.filter(
      (statement) =>
        !statement.startsWith("BEGIN") &&
        statement !== "COMMIT" &&
        !statement.includes("set_config"),
    );
    expect(businessStatements).toEqual([
      "DELETE FROM user_sessions WHERE user_id=$1 AND expires_at <= $2",
      "INSERT INTO user_sessions( token_digest,user_id,personal_tenant_id,created_at,expires_at ) VALUES ($1,$2,$3,$4,$5)",
    ]);
  });
});
