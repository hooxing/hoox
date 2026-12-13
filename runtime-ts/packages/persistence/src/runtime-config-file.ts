import { canonicalJson, digestCanonical } from "@hoox/domain";
import type {
  MemoryProviderConfiguration,
  ModelProviderConfiguration,
  RuntimeSettingsConfiguration,
  SandboxProviderProfile,
  SandboxRoutingConfiguration,
} from "@hoox/admin-control";
import {
  isRuntimeConfigContent,
  RUNTIME_CONFIG_MAX_BYTES,
  RUNTIME_CREDENTIAL_KINDS,
  WEB_PROVIDERS,
  type RuntimeConfigPreview,
  type SaveWebToolsConfiguration,
} from "@hoox/protocol";
import {
  isEncryptedModelProviderCredential,
  type ModelProviderCredentialCipher,
} from "./model-provider-credential.js";

type Model = { configuration: ModelProviderConfiguration; apiKey: string };
export interface RuntimeConfig {
  model?: Model;
  title?: Model;
  memory?: { configuration: MemoryProviderConfiguration; apiKey?: string };
  settings?: RuntimeSettingsConfiguration;
  profiles: { configuration: SandboxProviderProfile; apiKey?: string }[];
  routing?: SandboxRoutingConfiguration;
  web?: SaveWebToolsConfiguration;
}

type CredentialKind = (typeof RUNTIME_CREDENTIAL_KINDS)[number];
function credentials(config: RuntimeConfig) {
  const kinds: CredentialKind[] = [];
  if (config.model) kinds.push("model");
  if (config.title) kinds.push("title");
  if (config.memory?.apiKey) kinds.push("memory");
  for (const profile of config.profiles)
    if (profile.apiKey) kinds.push(profile.configuration.providerKey);
  for (const provider of WEB_PROVIDERS) if (config.web?.apiKeys?.[provider]) kinds.push(provider);
  return kinds;
}

const binding = (kinds: CredentialKind[]) => `runtime-config:v1:${canonicalJson(kinds)}`;

export function sealConfig(cipher: ModelProviderCredentialCipher, config: RuntimeConfig) {
  if (!isRuntimeConfigContent(config)) throw new TypeError("当前配置不支持导出");
  const kinds = credentials(config);
  const payload = {
    version: 1,
    credentials: kinds,
    encrypted: cipher.encrypt(binding(kinds), canonicalJson(config)),
  };
  const file = canonicalJson({ ...payload, checksum: digestCanonical(payload) });
  if (Buffer.byteLength(file) > RUNTIME_CONFIG_MAX_BYTES) throw new TypeError("运行配置文件过大");
  return { file };
}

export function openConfig(
  cipher: ModelProviderCredentialCipher,
  file: string,
): RuntimeConfig | RuntimeConfigPreview {
  const invalid: RuntimeConfigPreview = { status: "invalid", items: [] };
  try {
    if (Buffer.byteLength(file) > RUNTIME_CONFIG_MAX_BYTES) return invalid;
    const { version, credentials: kinds, encrypted, checksum } = JSON.parse(file);
    if (typeof version !== "number") return invalid;
    if (version !== 1) return { status: "version", items: [] };
    if (
      !Array.isArray(kinds) ||
      kinds.length > RUNTIME_CREDENTIAL_KINDS.length ||
      kinds.some((kind) => !RUNTIME_CREDENTIAL_KINDS.includes(kind)) ||
      !isEncryptedModelProviderCredential(encrypted)
    )
      return invalid;
    const payload = { version, credentials: kinds, encrypted };
    if (
      encrypted.version !== 1 ||
      Object.keys(encrypted).length !== 4 ||
      checksum !== digestCanonical(payload) ||
      file !== canonicalJson({ ...payload, checksum })
    )
      return invalid;
    // GCM 允许短标签，文件协议只接受完整标签及唯一的 base64url 编码。
    for (const value of [encrypted.nonce, encrypted.authTag, encrypted.ciphertext]) {
      if (Buffer.from(value, "base64url").toString("base64url") !== value) return invalid;
    }
    if (encrypted.authTag.length !== 22 || encrypted.nonce.length !== 16) return invalid;
    let content: string;
    try {
      content = cipher.decrypt(binding(kinds), encrypted);
    } catch {
      // 未通过认证时仅投影白名单中的凭据类别，不信任文件提供的名称或任何配置。
      return {
        status: "keyMismatch",
        items: kinds.map((kind) => ({ kind, change: "credential" })),
      };
    }
    const config: unknown = JSON.parse(content);
    if (!isRuntimeConfigContent(config)) return invalid;
    const targets = config.routing?.targets ?? [];
    if (
      targets.length !== config.profiles.length ||
      config.profiles.some(
        ({ configuration }, index) => configuration.providerKey !== targets[index]?.providerKey,
      )
    )
      return invalid;
    return config;
  } catch {
    return invalid;
  }
}

export function changes(current: RuntimeConfig, next: RuntimeConfig) {
  const items: RuntimeConfigPreview["items"] = [];
  type Item = (typeof items)[number];
  function add(
    kind: Item["kind"],
    before: unknown,
    after: unknown,
    info: Omit<Item, "kind" | "change"> = {},
  ) {
    if (after === undefined) return;
    items.push({
      kind,
      change:
        before === undefined
          ? "add"
          : canonicalJson(before) === canonicalJson(after)
            ? "same"
            : "modify",
      ...info,
    });
  }
  for (const kind of ["model", "title"] as const) {
    const model = next[kind];
    if (model)
      add(kind, current[kind], model, {
        name: model.configuration.displayName,
        models: model.configuration.models.length,
      });
  }
  if (next.memory)
    add("memory", current.memory, next.memory, { name: next.memory.configuration.displayName });
  function settings(config: RuntimeConfig) {
    const title = config.settings?.titleGeneration;
    return title?.enabled
      ? {
          ...config.settings,
          titleGeneration: { ...title, providerRevision: undefined },
          title: config.title ?? config.model,
        }
      : config.settings;
  }
  if (next.settings)
    add("settings", settings(current), settings(next), {
      concurrency: {
        worker: next.settings.workerMaxConcurrentRuns,
        user: next.settings.userMaxConcurrentRunsPerTenant,
      },
    });
  for (const profile of next.profiles) {
    const { providerKey, displayName } = profile.configuration;
    const target = next.routing?.targets.find((t) => t.providerKey === providerKey);
    add(
      providerKey,
      current.profiles.find((p) => p.configuration.providerKey === providerKey),
      profile,
      {
        name: displayName,
        ...(target && next.routing?.mode === "weighted" ? { weight: target.weight } : {}),
      },
    );
  }
  function routing(config: RuntimeConfig) {
    return (
      config.routing && {
        mode: config.routing.mode,
        targets: config.routing.targets.map(({ providerKey, weight }) => ({ providerKey, weight })),
        profiles: config.profiles,
      }
    );
  }
  add("routing", routing(current), routing(next), { weighted: next.routing?.mode === "weighted" });
  if (next.web) {
    const { enabled, searchProvider, fetchProvider } = next.web;
    add("web", current.web, next.web, { web: { enabled, searchProvider, fetchProvider } });
  }
  // 名称是可编辑的，不允许把误粘贴在名称里的托管凭据带回浏览器。
  const keys = [
    next.model?.apiKey,
    next.title?.apiKey,
    next.memory?.apiKey,
    ...next.profiles.map((profile) => profile.apiKey),
    ...Object.values(next.web?.apiKeys ?? {}),
  ];
  for (const item of items)
    if (keys.some((key) => key && item.name?.includes(key))) delete item.name;
  return items;
}
