export function assertBackupSecrets(content: string): void;

export function completeSecrets(existing: Record<string, string>): Record<string, string>;

export function renderEnvironmentFiles(
  secrets: Record<string, string>,
  options?: {
    publicUrl?: string | undefined;
    filesUrl?: string | undefined;
    databaseHost?: string;
    s3Endpoint?: string;
  },
): Record<"infra" | "migration" | "api" | "worker" | "scheduler" | "admin", Record<string, string>>;
