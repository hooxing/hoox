import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { parseProductionPostgresTransport } from "@hoox/process-runtime";
import { PersistenceError } from "./errors.js";
import type { PostgresPoolOptions } from "./postgres.js";

export async function loadDatabaseCliEnvironment(
  inherited: Readonly<NodeJS.ProcessEnv>,
  environmentFile: string | URL = new URL("../../../../.env", import.meta.url),
): Promise<Readonly<NodeJS.ProcessEnv>> {
  if (inherited.RUNTIME_ENV !== "development") return Object.freeze({ ...inherited });
  try {
    return Object.freeze({ ...parseEnv(await readFile(environmentFile, "utf8")), ...inherited });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return Object.freeze({ ...inherited });
    }
    throw new Error("DATABASE_DEVELOPMENT_ENV_FILE_UNREADABLE", { cause: error });
  }
}

export function resolveDatabaseCliTransport(
  runtimeEnvironment: string | undefined,
  connectionString: string,
  key: "MIGRATION_DATABASE_URL" | "DATABASE_BOOTSTRAP_URL",
): Pick<PostgresPoolOptions, "connectionString" | "ssl"> {
  if (runtimeEnvironment === "development") return { connectionString };
  try {
    return parseProductionPostgresTransport(connectionString);
  } catch {
    throw new PersistenceError(
      "CONSTRAINT_VIOLATION",
      `PRODUCTION_DATABASE_TRANSPORT_INVALID: ${key}`,
    );
  }
}
