import {
  type SaveWebToolsConfiguration,
  WEB_DEFAULT_RESULT_COUNT,
  WEB_PROVIDERS,
  type WebProvider,
  type WebToolsConfiguration,
} from "@hoox/protocol";
import type { Pool, PoolClient } from "pg";
import {
  type EncryptedModelProviderCredential,
  isEncryptedModelProviderCredential,
  type ModelProviderCredentialCipher,
} from "./model-provider-credential.js";
import { withControlTransaction } from "./control-transaction.js";

type ConfigRow = {
  enabled: boolean;
  search_provider: WebToolsConfiguration["searchProvider"];
  fetch_provider: WebToolsConfiguration["fetchProvider"];
  default_result_count: number;
};
type SecretRow = ConfigRow & {
  credentials: Partial<Record<WebProvider, EncryptedModelProviderCredential>>;
};
const configColumns = "enabled, search_provider, fetch_provider, default_result_count";

function config(row: ConfigRow) {
  return {
    enabled: row.enabled,
    searchProvider: row.search_provider,
    fetchProvider: row.fetch_provider,
    defaultResultCount: row.default_result_count,
  };
}

function projectAdminConfiguration(row: SecretRow): WebToolsConfiguration {
  return {
    ...config(row),
    configuredProviders: {
      deepseek: isEncryptedModelProviderCredential(row.credentials.deepseek),
      baidu: isEncryptedModelProviderCredential(row.credentials.baidu),
      tavily: isEncryptedModelProviderCredential(row.credentials.tavily),
    },
  };
}

function binding(provider: WebProvider) {
  return `web-tools:v1:${provider}`;
}

function decrypt(cipher: ModelProviderCredentialCipher, row: SecretRow, provider: WebProvider) {
  const encrypted = row.credentials[provider];
  if (encrypted === undefined) return undefined;
  if (!isEncryptedModelProviderCredential(encrypted))
    throw new Error("WEB_TOOL_CREDENTIAL_INVALID");
  return cipher.decrypt(binding(provider), encrypted);
}

async function read<T extends ConfigRow>(
  client: Pool | PoolClient,
  columns: string,
  lock = "",
): Promise<T> {
  const query = `SELECT ${columns} FROM web_tools_configuration WHERE singleton ${lock}`;
  // 调用点仅使用本模块的固定列名和锁定方式。
  const result = await client.query<T>(query);
  if (!result.rows[0]) throw new Error("WEB_TOOLS_CONFIGURATION_UNAVAILABLE");
  return result.rows[0];
}

export class PgAdminWebToolsConfigurationRepository {
  constructor(
    private readonly pool: Pool | PoolClient,
    private readonly cipher: ModelProviderCredentialCipher,
  ) {}

  private async transaction<T>(actor: string, operation: (client: PoolClient) => Promise<T>) {
    return withControlTransaction(this.pool, actor, operation);
  }

  async savedConfiguration(actor: string): Promise<SaveWebToolsConfiguration | undefined> {
    return this.transaction(actor, async (client) => {
      const row = await read<SecretRow & { saved: boolean }>(
        client,
        `${configColumns}, credentials, updated_by IS NOT NULL AS saved`,
      );
      if (!row.saved) return undefined;
      const apiKeys: NonNullable<SaveWebToolsConfiguration["apiKeys"]> = {};
      for (const provider of WEB_PROVIDERS)
        apiKeys[provider] = decrypt(this.cipher, row, provider) ?? null;
      return { ...config(row), apiKeys };
    });
  }

  async get(actor: string): Promise<WebToolsConfiguration> {
    return this.transaction(actor, async (client) =>
      projectAdminConfiguration(await read<SecretRow>(client, `${configColumns}, credentials`)),
    );
  }

  async save(actor: string, command: SaveWebToolsConfiguration): Promise<WebToolsConfiguration> {
    return this.transaction(actor, async (client) => {
      const row = await read<SecretRow>(client, `${configColumns}, credentials`, "FOR UPDATE");
      const credentials = { ...row.credentials };
      for (const provider of WEB_PROVIDERS) {
        const key = command.apiKeys?.[provider];
        if (key === null) delete credentials[provider];
        else if (key !== undefined)
          credentials[provider] = this.cipher.encrypt(binding(provider), key);
      }
      if (
        command.enabled &&
        [command.searchProvider, command.fetchProvider].some(
          (provider) => provider !== null && credentials[provider] === undefined,
        )
      )
        throw new TypeError("启用的网页服务须配置 API Key");
      const result = await client.query<SecretRow>(
        `
        UPDATE web_tools_configuration
        SET enabled=$1, search_provider=$2, fetch_provider=$3, default_result_count=$4,
            credentials=$5::jsonb, updated_by=$6
        WHERE singleton
        RETURNING ${configColumns}, credentials
      `,
        [
          command.enabled,
          command.searchProvider,
          command.fetchProvider,
          command.defaultResultCount ?? WEB_DEFAULT_RESULT_COUNT,
          JSON.stringify(credentials),
          actor,
        ],
      );
      if (!result.rows[0]) throw new Error("WEB_TOOLS_CONFIGURATION_UNAVAILABLE");
      return projectAdminConfiguration(result.rows[0]);
    });
  }

  async resolveKey(actor: string, provider: WebProvider): Promise<string | undefined> {
    return this.transaction(actor, async (client) =>
      decrypt(
        this.cipher,
        await read<SecretRow>(client, `${configColumns}, credentials`),
        provider,
      ),
    );
  }
}

export class PgRuntimeWebToolsConfigurationRepository {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: ModelProviderCredentialCipher,
  ) {}

  async readConfiguration() {
    return config(await read<ConfigRow>(this.pool, configColumns));
  }

  async resolveConnection(operation: "search" | "fetch") {
    const row = await read<SecretRow>(this.pool, `${configColumns}, credentials`);
    const provider = operation === "search" ? row.search_provider : row.fetch_provider;
    const apiKey =
      row.enabled && provider !== null ? decrypt(this.cipher, row, provider) : undefined;
    return { ...config(row), ...(apiKey === undefined ? {} : { apiKey }) };
  }
}
