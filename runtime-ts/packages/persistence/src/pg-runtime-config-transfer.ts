import { randomUUID } from "node:crypto";
import {
  AdminControlService,
  AdminControlServiceError,
  type ControlRevision,
  type ModelProviderConfiguration,
  type ProviderProbePort,
  type ManagedSandboxProviderKey,
} from "@hoox/admin-control";
import { canonicalJson, digestCanonical } from "@hoox/domain";
import type { RuntimeConfigPreview, RuntimeConfigImport } from "@hoox/protocol";
import type { Pool, PoolClient } from "pg";
import type { ModelProviderCredentialCipher } from "./model-provider-credential.js";
import { PgAdminControlRepository } from "./pg-admin-control.js";
import { PgAdminWebToolsConfigurationRepository } from "./pg-web-tools-configuration.js";
import { PgSandboxControlRepository } from "./pg-sandbox-configuration.js";
import { withControlTransaction } from "./control-transaction.js";
import { changes, openConfig, sealConfig, type RuntimeConfig } from "./runtime-config-file.js";

type Probe = Parameters<PgSandboxControlRepository["probeProfile"]>[3];
type ProbeResults = Map<ManagedSandboxProviderKey, Awaited<ReturnType<Probe>>>;

class TransferSession {
  readonly control: PgAdminControlRepository;
  readonly sandbox: PgSandboxControlRepository;
  readonly web: PgAdminWebToolsConfigurationRepository;
  constructor(
    pool: Pool,
    client: PoolClient,
    cipher: ModelProviderCredentialCipher,
    readonly actor: string,
  ) {
    this.control = new PgAdminControlRepository(pool, cipher, undefined, client);
    this.sandbox = new PgSandboxControlRepository(client, cipher);
    this.web = new PgAdminWebToolsConfigurationRepository(client, cipher);
  }

  private async model(revision: ControlRevision<ModelProviderConfiguration>) {
    const configuration = revision.configuration;
    const apiKey = await this.control.resolveModelCredential(
      this.actor,
      configuration.providerKey,
      revision.revision,
    );
    if (!apiKey) throw new TypeError("模型缺少托管凭据");
    return { configuration, apiKey };
  }

  async read(): Promise<RuntimeConfig> {
    const { actor, control } = this;
    if ((await control.resolveRole(actor)) !== "admin")
      throw new AdminControlServiceError("NOT_AUTHORIZED");
    const models = await control.listModelProviders(actor);
    const active = models.find((item) => item.status === "active");
    const memory = (await control.listMemoryProviders(actor)).find(
      (item) => item.status === "active",
    );
    const settings = (await control.getActiveRuntimeSettings(actor))?.configuration;
    const title = settings?.titleGeneration;
    const { routing } = await this.sandbox.overview(actor);
    const web = await this.web.savedConfiguration(actor);
    const config: RuntimeConfig = {
      profiles: await this.sandbox.activeProfiles(actor),
      ...(routing ? { routing } : {}),
      ...(web ? { web } : {}),
    };
    if (active) config.model = await this.model(active);
    if (settings) config.settings = settings;
    if (title?.enabled) {
      const selected = models.find(
        (item) =>
          item.configuration.providerKey === title.providerKey &&
          item.revision === title.providerRevision,
      );
      if (!selected) throw new TypeError("标题模型缺失");
      if (selected !== active) config.title = await this.model(selected);
    }
    if (memory) {
      const configuration = memory.configuration;
      const apiKey = await control.resolveMemoryCredential(
        actor,
        configuration.providerKey,
        memory.revision,
      );
      if (configuration.apiSecretRef === "managed:memory-api" && !apiKey)
        throw new TypeError("记忆服务缺少托管凭据");
      config.memory = { configuration, ...(apiKey ? { apiKey } : {}) };
    }
    return config;
  }

  async apply(
    next: RuntimeConfig,
    items: RuntimeConfigPreview["items"],
    results: ProbeResults,
    probes: ProviderProbePort,
    requestDigest: string,
  ) {
    const { actor, control, sandbox } = this;
    const service = new AdminControlService(control, control, probes, []);
    const context = () => ({ actorUserId: actor, idempotencyKey: randomUUID(), requestDigest });
    const changed = new Set(items.filter((i) => i.change !== "same").map((i) => i.kind));
    if (!changed.size) return;
    // 标题可能引用同一供应商的旧修订，先创建独立修订，再保存默认模型。
    let independentTitle: number | undefined;
    if (next.title && changed.has("settings")) {
      if (changed.has("title")) {
        independentTitle = (
          await service.createModelDraft(context(), {
            ...next.title.configuration,
            apiKey: next.title.apiKey,
          })
        ).revision;
      } else {
        const existing = (await control.getActiveRuntimeSettings(actor))?.configuration
          .titleGeneration;
        independentTitle = existing?.enabled ? existing.providerRevision : undefined;
      }
    }
    let modelRevision = (await control.listModelProviders(actor)).find(
      (m) => m.status === "active",
    )?.revision;
    if (next.model && changed.has("model")) {
      modelRevision = (
        await service.saveModelConfiguration(context(), {
          ...next.model.configuration,
          apiKey: next.model.apiKey,
          expectedGeneration: await control.generation(actor),
        })
      ).revision;
    }
    if (next.memory && changed.has("memory")) {
      const { configuration, apiKey } = next.memory;
      await service.saveMemoryConfiguration(context(), {
        ...configuration,
        ...(apiKey ? { apiKey } : {}),
        expectedGeneration: await control.generation(actor),
      });
    }
    if (next.settings && changed.has("settings")) {
      const title = next.settings.titleGeneration;
      const titleRevision = next.title ? independentTitle : modelRevision;
      if (title?.enabled && !titleRevision) throw new TypeError("标题模型缺失");
      await service.saveRuntimeSettingsConfiguration(context(), {
        ...next.settings,
        ...(title?.enabled && titleRevision
          ? { titleGeneration: { ...title, providerRevision: titleRevision } }
          : {}),
        expectedGeneration: await control.generation(actor),
      });
    }
    if (next.web && changed.has("web")) await this.web.save(actor, next.web);
    if (next.routing && changed.has("routing")) {
      const current = await sandbox.overview(actor);
      let generation = current.generation;
      const targets = [];
      for (const target of next.routing.targets) {
        const key = target.providerKey;
        const profile = next.profiles.find((item) => item.configuration.providerKey === key);
        if (!profile || !results.has(key)) throw new TypeError("沙箱配置缺失");
        let revision = current.routing?.targets.find((t) => t.providerKey === key)?.profileRevision;
        if (changed.has(key)) {
          revision = (
            await sandbox.saveProfile(actor, { ...profile, expectedGeneration: generation++ })
          ).revision;
        }
        if (!revision) throw new TypeError("沙箱版本缺失");
        const result = await sandbox.probeProfile(actor, key, revision, async () =>
          results.get(key),
        );
        generation++;
        if (!result.healthy) throw new AdminControlServiceError("PROBE_FAILED");
        targets.push({ ...target, profileRevision: revision });
      }
      await sandbox.publishRouting(actor, {
        expectedGeneration: generation,
        configuration: { mode: next.routing.mode, targets },
      });
    }
    await control.recordRuntimeImport(actor, changed.size);
  }
}

export class PgRuntimeConfigTransfer {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: ModelProviderCredentialCipher,
    private readonly probes: ProviderProbePort,
    private readonly probeSandbox: Probe,
  ) {}

  private snapshot<T>(actor: string, run: (config: RuntimeConfig) => T) {
    return withControlTransaction(
      this.pool,
      actor,
      async (client) => {
        const session = new TransferSession(this.pool, client, this.cipher, actor);
        return run(await session.read());
      },
      { readOnly: true, isolationLevel: "REPEATABLE READ" },
    );
  }

  exportFile(actor: string) {
    return this.snapshot(actor, (config) => sealConfig(this.cipher, config));
  }

  private token(actor: string, file: string, current: RuntimeConfig) {
    return this.cipher.runtimeConfigSignature(
      canonicalJson({ actor, file: digestCanonical(file), current }),
    );
  }

  private async rejectedPreview(actor: string, preview: RuntimeConfigPreview) {
    if ((await new PgAdminControlRepository(this.pool, this.cipher).resolveRole(actor)) !== "admin")
      throw new AdminControlServiceError("NOT_AUTHORIZED");
    return preview;
  }

  preview(actor: string, file: string): Promise<RuntimeConfigPreview> {
    const next = openConfig(this.cipher, file);
    if ("status" in next) return this.rejectedPreview(actor, next);
    return this.snapshot(actor, (current) => {
      return {
        status: "ready",
        items: changes(current, next),
        token: this.token(actor, file, current),
      };
    });
  }

  async importFile(
    actor: string,
    { file, token }: RuntimeConfigImport,
  ): Promise<RuntimeConfigPreview> {
    const next = openConfig(this.cipher, file);
    if ("status" in next) throw new AdminControlServiceError("INVALID_INPUT");
    const planned = await this.snapshot(actor, (current) => {
      if (this.token(actor, file, current) !== token)
        throw new AdminControlServiceError("CONFLICT");
      return changes(current, next);
    });
    // 在持锁前探测，事务内重新核对预览，只有完全相同的配置才可使用该结果。
    const results: ProbeResults = new Map();
    if (planned.some((item) => item.kind === "routing" && item.change !== "same")) {
      await Promise.all(
        next.profiles.map(async (profile) => {
          try {
            const result = await this.probeSandbox(profile.configuration, profile.apiKey);
            if (result?.healthy === false) throw new AdminControlServiceError("PROBE_FAILED");
            results.set(profile.configuration.providerKey, result);
          } catch {
            throw new AdminControlServiceError("PROBE_FAILED");
          }
        }),
      );
    }
    return withControlTransaction(this.pool, actor, async (client) => {
      await client.query(
        "SELECT generation FROM admin_control_generation WHERE singleton='global' FOR UPDATE",
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':sandbox-control',0))",
      );
      await client.query(
        "SELECT singleton FROM web_tools_configuration WHERE singleton FOR UPDATE",
      );
      const session = new TransferSession(this.pool, client, this.cipher, actor);
      const current = await session.read();
      if (this.token(actor, file, current) !== token)
        throw new AdminControlServiceError("CONFLICT");
      await session.apply(next, planned, results, this.probes, digestCanonical(file));
      return { status: "applied" as const, items: planned };
    });
  }
}
