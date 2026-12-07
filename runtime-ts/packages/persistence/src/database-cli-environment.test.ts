import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDatabaseCliEnvironment } from "./database-cli-environment.js";

describe("数据库 CLI 环境", () => {
  let directory: string;
  let file: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "hoox-database-env-"));
    file = join(directory, ".env");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("仅用开发 .env 填充未注入的配置，不覆盖已显式注入的空值", async () => {
    await writeFile(
      file,
      "MIGRATION_DATABASE_URL=postgresql://file/current\nRUNTIME_ENV=production\nDATABASE_SCHEMA=local\nDATABASE_RUNTIME_ROLE=runtime\n",
    );
    await expect(
      loadDatabaseCliEnvironment(
        {
          RUNTIME_ENV: "development",
          MIGRATION_DATABASE_URL: "postgresql://injected/current",
          DATABASE_RUNTIME_ROLE: "",
        },
        file,
      ),
    ).resolves.toEqual({
      RUNTIME_ENV: "development",
      MIGRATION_DATABASE_URL: "postgresql://injected/current",
      DATABASE_SCHEMA: "local",
      DATABASE_RUNTIME_ROLE: "",
    });
  });

  it.each(["production", "test", undefined, "unknown"])(
    "RUNTIME_ENV=%s 时忽略 .env",
    async (mode) => {
      await writeFile(
        file,
        "RUNTIME_ENV=development\nMIGRATION_DATABASE_URL=postgresql://file/current\nDATABASE_SCHEMA=local\n",
      );
      const inherited = {
        RUNTIME_ENV: mode,
        MIGRATION_DATABASE_URL: "postgresql://injected/current",
      };
      await expect(loadDatabaseCliEnvironment(inherited, file)).resolves.toEqual(inherited);
    },
  );

  it("开发 .env 不存在时保留显式注入环境", async () => {
    const inherited = {
      RUNTIME_ENV: "development",
      MIGRATION_DATABASE_URL: "postgresql://injected/current",
    };
    await expect(loadDatabaseCliEnvironment(inherited, file)).resolves.toEqual(inherited);
  });
});
