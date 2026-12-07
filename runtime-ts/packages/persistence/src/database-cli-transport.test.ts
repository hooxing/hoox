import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

const { poolConstructed } = vi.hoisted(() => ({ poolConstructed: vi.fn() }));

vi.mock("pg", () => ({
  Pool: class {
    constructor(options: unknown) {
      poolConstructed(options);
    }
    on() {}
    async connect() {
      throw new Error("无需连接真实数据库");
    }
    async end() {}
  },
}));

const inputs = {
  DATABASE_SCHEMA: "hoox_test",
  DATABASE_RUNTIME_ROLE: "hoox_runtime",
  DATABASE_MIGRATOR_ROLE: "hoox_migrator",
  DATABASE_SKILL_PUBLISHER_ROLE: "hoox_skill_publisher",
  DATABASE_WORKER_COORDINATOR_ROLE: "hoox_worker_coordinator",
  DATABASE_TEAM_COORDINATOR_ROLE: "hoox_team_coordinator",
  DATABASE_TRAJECTORY_DIRECTORY_ROLE: "hoox_trajectory_directory",
  DATABASE_WEBHOOK_DISPATCHER_ROLE: "hoox_webhook_dispatcher",
  DATABASE_ADMIN_CONTROL_ROLE: "hoox_admin_control",
};
const dsn = "postgresql://hoox:replace-with-test-credential@postgres.example.invalid:5432/hoox";
const cases = [
  {
    command: "db:migrate:up",
    key: "MIGRATION_DATABASE_URL",
    run: () => import("./cli.js"),
  },
  {
    command: "db:evaluation-role:bootstrap",
    key: "DATABASE_BOOTSTRAP_URL",
    run: () => import("./evaluation-role-bootstrap-cli.js"),
  },
] as const;

function configure(key: string, connectionString: string) {
  vi.stubEnv("RUNTIME_ENV", "production");
  vi.stubEnv(key, connectionString);
  for (const [name, value] of Object.entries(inputs)) vi.stubEnv(name, value);
}

describe.each(cases)("$command TLS", ({ key, run }) => {
  let stderr: MockInstance<typeof console.error>;
  let exitCode: typeof process.exitCode;
  let argv: typeof process.argv;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    exitCode = process.exitCode;
    argv = process.argv;
    process.argv = [process.execPath, "cli.js", "up"];
  });

  afterEach(() => {
    process.exitCode = exitCode;
    process.argv = argv;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(["", "?sslmode=require", "?sslmode=disable", "?sslmode=verify-full&sslmode=verify-full"])(
    "在生产中拒绝无效 DSN 后缀 %j，不创建连接池或回显凭据",
    async (suffix) => {
      configure(key, dsn + suffix);
      await run();
      expect(process.exitCode).toBe(1);
      expect(poolConstructed).not.toHaveBeenCalled();
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(`PRODUCTION_DATABASE_TRANSPORT_INVALID: ${key}`),
      );
      expect(stderr.mock.calls.flat().join(" ")).not.toContain("replace-with-test-credential");
    },
  );

  it("移除 verify-full 查询参数并显式配置证书验证", async () => {
    configure(key, `${dsn}?sslmode=verify-full`);
    await run();
    expect(poolConstructed).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionString: dsn,
        ssl: { rejectUnauthorized: true },
      }),
    );
  });

  it.each([undefined, "test"])("RUNTIME_ENV=%s 时不降级成明文连接", async (mode) => {
    configure(key, dsn);
    vi.stubEnv("RUNTIME_ENV", mode);
    await run();
    expect(poolConstructed).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("PRODUCTION_DATABASE_TRANSPORT_INVALID"),
    );
  });

  it("显式开发模式仍接受本地非 TLS DSN", async () => {
    configure(key, dsn);
    vi.stubEnv("RUNTIME_ENV", "development");
    await run();
    expect(poolConstructed).toHaveBeenCalledWith(
      expect.objectContaining({ connectionString: dsn }),
    );
    expect(poolConstructed.mock.calls[0]?.[0]).not.toHaveProperty("ssl");
  });
});
